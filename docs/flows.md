# Flows and flow ranking

BIF records how each company in the picture, your own included, lets people get a job done (sign up,
sign in, recover an account, pay, cancel, invite a teammate, get support) and ranks the ways of doing
the same job against each other.

Code: `src/core/flows/`. Settings: [configuration.md](configuration.md#flows). Design:
[superpowers/specs/2026-11-14-flow-records-and-ranking-design.md](superpowers/specs/2026-11-14-flow-records-and-ranking-design.md).

## Flow records

In `deep_dives` a worker lists the flows a subject offers and gives each one a type from the
business's catalog: sign-up, sign-in, account recovery, onboarding, pricing and plan choice,
checkout, cancel or downgrade, invite a teammate, get support. A new type is *proposed* and takes part
in rankings once you accept it or merge it into another.

The worker walks a flow one screen at a time and saves it with `save_flow`:

- the goal, and whether it was reached (or where and why the walk stopped: payment, phone, identity
  check, captcha, …);
- per step: what was done, what was seen, what was asked for, the page address and the screenshot,
  and what a first-time user would have expected to see (see below).

A subject can have several *variants* of one type (sign-up by email, by single sign-on). The one it
puts first is the *primary*, and only primaries are ranked unless you ask for every variant.

A flow is a living record, like a fact. A re-walk with the same steps confirms it: at once when the
version is its own task's, or one no task verified yet (the re-walk takes it over); when another task
verified the version, the confirmation (the count, the date and the walk's primary choice) counts only
once the re-walk's own task is verified, and is dropped when it fails, ends unverified, is an
experiment arm or goes back to the queue (its retry confirms again). Changed steps are reported to the
worker, which saves a new version that becomes current when its task is verified. A flow that stopped before its goal is kept, ranked on the steps walked and marked
*partial*.

## Expected vs seen

Before each action the worker writes what a first-time user from the node's audience would expect to
see next. After it, it compares that with what it saw. `save_flow` takes three optional fields per
step:

- `expected`: the expectation, one or two sentences, stored redacted and fence-stripped like the
  observation;
- `expectation`: `met`, `partly` or `not_met`;
- `mismatch`, only when it was `partly` or `not_met`: `asked_more` (asked for more than expected),
  `extra_step`, `cost_or_plan` (a price, plan or commitment not expected), `missing_option`,
  `different_result`, `error` or `other`.

`save_flow` refuses an incomplete or contradictory set (an expectation without `expected`, `expected`
without an expectation, no mismatch on `partly` / `not_met`, a mismatch on `met`) and says what to send.
The worker writes the expectation before acting, but BIF cannot check the order, and the worker itself
judges met or not (no text comparison in code). The reviewer checks a `met` or `not_met` against the
step's screenshot.

A walk that confirms a version whose steps have no expectations fills them in. On a version another
task verified the fill waits with the walk: the walk's own `save_flow` result reads it, nothing else
does, and it fills the steps that still have none only when the walk's task is verified (the first
verified walk wins a step); when the walk does not verify, only its own fill goes. Two walks of one
version each keep their own fill meanwhile.

Each step keeps who wrote its expected text (the run and task). Its upload status is judged when the
text is read or exported, by one rule for both: when the writer's run or its task is upload-exposed (the
run, or another run of the task, was shown upload-derived text, also when that is known only later, say
an upload with the same bytes as a page it read), the flow is upload-derived. Reads of it are then
upload-exposed, and what cites it follows the export rules, in the reviewer prompt, `expand`, briefs and
the export alike.

The steps that were `partly` or `not_met` are friction evidence (`flowFriction`,
`src/core/flows/friction.ts`):

- `save_flow` returns them next to the unanswered checks, and the worker cites them in the checks they
  bear on ("asks only for what the next step needs");
- persona head-to-heads see "Expected" and "Not as expected" under each step (every step with an
  expectation in a focused comparison, the misses only in a broad sitting), and `expand` of a flow
  serves the fields;
- the reviewer's flow lines show them;
- on the Flows page a step card shows "Expected" above "What we saw", with a badge on a mismatch; the
  steps of a flow, the ranking row and the compare view say "2 of 8 steps not as expected".

What it does not change:

- **Scores.** Mismatches change neither the checklist score nor the rank score. They are evidence the
  checks and the personas already weigh.
- **Sameness.** Expectations are the walker's prediction, not the flow, so they are not part of the
  step hash. Two walks with the same steps confirm each other whatever they expected. A confirming
  walk fills the expectations the current version's steps lack (recorded as a harness Decision
  `flow_expectations_added`) and keeps the ones they have.
- **Old records.** Steps saved before expectations existed read "not recorded". They never count as
  met, and every count says how many steps had an expectation.

## Checklists

A general checklist applies to every flow (dead ends, errors that say how to fix them, asking only
for what the next step needs, deceptive patterns, keyboard and phone-width use, …). Sign-up, sign-in,
account recovery and checkout have their own, built from published guidance (NIST SP 800-63B, WCAG
2.2, web.dev, GOV.UK, Baymard, NN/g) and active from the first run.

Workers answer the checks with `save_flow_checks`. An *objective* check counts in the checklist score
(the weighted share of applicable checks passed). An *audience-dependent* one is only recorded and
shown to the personas. An agent may propose a checklist for a new type; it waits for you.

## Reviews

A `flow_reviews` task collects public feedback (app stores, review sites, forums, support boards)
with `save_review_mentions`. Each quote is checked against its stored page, stored once, dated, with
a polarity and, when clear, the flow type and check it speaks to.

Reviews answer what a walkthrough cannot see ("does the code arrive?"). At least
`minMentionsForCheck` recent, confidently attributed complaints make the check *reported problem*
(or *disputed* when they contradict a walkthrough's pass). Fewer leave it at *no signal*, which
neither helps nor hurts the score. Thin review coverage is normal and reads as "no signal", never as
"no problems".

## The ranking rule

The `flow_ranking` phase (a runner phase after `deep_dives` and `stakeholders`) ranks each node's
flows per flow type. Existing schedules were updated to include the ranking step: once, on upgrade,
`flow_ranking` was added right after `deep_dives` in every schedule that has `deep_dives` and did not
have it.

Your overrides come first: "this one is better than that one" is a hard rule the order always keeps.
Below them:

```
rank score = coverage × checklist score + (1 − coverage) × persona score
```

Coverage (0–1, per checklist: sign-in 0.7; sign-up, checkout and account recovery 0.6; the general
checklist alone 0.3) says how much of the job the checklist can settle. So the more a flow type is a
matter of taste, the more the personas count. Scores within `tieMargin` are ordered by the personas'
direct head-to-head. A flow alone in its type shows "no comparison".

Opening a position shows both scores, the coverage, each check with its evidence, the verdicts, the
review counts and your rulings.

## Persona head-to-heads, simulated

The node's audience personas judge in two stages.

1. **Broad.** Each persona reads all flows of a type in one sitting (overlapping groups when there
   are many) and gives a verdict on every pair: winner or tie, strength, confidence and a short
   reason.
2. **Focused.** Single pairs get a second look when the persona was unsure, the personas split, the
   verdicts form a loop, the two flows are close or decide a top-three place, a verdict strongly
   contradicts the checklist, or you disagreed with it (at most `maxFocusedComparisons` per round).

Personas see the steps, the audience-dependent answers, the notable note and a review digest, all
fenced as untrusted text, never the checklist score. Verdicts are labelled simulated and kept until
either flow or the persona has a new version, so a recurring round only judges new or stale pairs.
With a `personaPanel` block a persona judges on its panel seat (see
[persona-panel.md](persona-panel.md#seats)).

## Your reactions, with reasons

The **Flows** page shows flow types down the side and the chosen type's ranking (rank, checklist,
personas, reviews). Open a flow for its screenshot strip, checks, reviews and verdicts, or compare two
side by side.

You can, each with an optional reason:

- agree or disagree with a position or a verdict;
- override a pair;
- correct a check;
- accept, edit, merge or reject a proposed flow type;
- accept (with your coverage) or reject a proposed checklist;
- edit a checklist, the built-in ones too: its coverage, a check's weight or question, or remove a
  check. Saving makes a new version and says how many flows need a re-walk. Adding checks is not
  offered yet;
- correct a review's attribution.

Each is a feedback event naming exactly what it reacts to (for a verdict also the persona, its
version, the stage and both flow versions). Agreement is kept like disagreement. A ruling follows its
two flows to new versions and then asks whether it still holds. "What changed" lists new flows, new
versions, confirmations and rank moves.

Flows stay inside their business tree. Upload-derived flows follow the export rules (see
[privacy-and-export.md](privacy-and-export.md)), and persona verdicts are never exported as training
data.

API under `/api/workspaces/:id/flows`: `types`, `rankings/:flowTypeId`, `checklists`, `compare`,
`:flowId`, and the reaction, override, decision and `checklists/:checklistId/edit` routes.

## Not built yet

- Personas change only through persona learning in the weekly retro (see
  [personas.md](personas.md#persona-learning)), never at the moment you react.
- Stakeholder personas do not judge flows.
- Only web flows are walked, not mobile apps.
