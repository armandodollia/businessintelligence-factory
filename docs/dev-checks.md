# Developer checks

Two scripts for BIF's own development (design `superpowers/specs/2026-11-26-review-signals-design.md` §6).
They answer questions about prompts that the test suite cannot: would this reviewer change have judged
past work better, and how much of what the personas say is noise.

| Script | Use it when |
|---|---|
| `npm run devcheck:replay` | You changed `reviewer.md`, want to add a reviewer rule by hand, or a lesson proposal for the reviewer is pending and you want to know what it does before you accept it. |
| `npm run devcheck:flips` | You want to know how stable persona reactions and flow head-to-heads are, before trusting a difference between two of them or after changing a persona or panel prompt. |

Worker prompt changes are not covered (ruling R27). Experiments measure those, with full re-runs.

## What they never do

- **They never write the live data directory.** Each run copies `--data` into a new temporary
  directory first: the database with `VACUUM INTO`, every other file next to it (a clone on APFS), the
  browser profile left out. While a server has the database open, the copy is read through a read-only
  connection. Otherwise the database file is copied byte for byte and vacuumed from the copy, because
  opening the live file, even read-only, would create its `-wal` and `-shm` files. Personas whose
  agent.md path points into the live directory are pointed at the copy. The copy is removed at the end
  unless `--keep` is given.
- **They never start an agent without `--real`.** Without it they print the plan (cases or samples,
  agent runs, estimated cost) and stop. With it, runs go through a real Supervisor on the copy, with no
  scheduler, no resumed work and no escalations.
- **They never write a manifest or report into the live data directory or this checkout.** `--out` and
  `--json` there are refused.

The copy holds the user's data like the original does. Keep it (`--keep`) only as long as you need it.

## Prompt-change replay

```sh
npm run devcheck:replay -- freeze --data <dir> [--workspace <id>] [--with-plants] [--out <file>] [--keep]
npm run devcheck:replay -- run --data <dir> --cases <file> \
  (--append <file> | --lesson <proposalId> | --replace-base <file>) \
  [--model <provider/model>] [--repeat 1] [--limit N] [--old stored] [--budget-usd X] [--json <file>] \
  [--config bif.config.json] [--keep] [--real]
```

**`freeze`** lists the tasks whose right review verdict the user settled afterwards:

| Expected | Settled by |
|---|---|
| fail | a verified task whose output the user excluded (the `excluded_after_pass` outcome that marks its passing review `weak-review`), the exclusion still standing |
| fail | a reviewer-audit miss that the user then confirmed by excluding an output of the task |
| pass | a verified task with at least one agreeing rating by the user on its outputs or its decisions, no disagreeing rating, no output excluded, and none of its facts replaced or retracted since |
| pass | an unverified task whose output the user then included, the inclusion still standing |

A task settled both ways is left out, and so are experiment tasks. Each case lists the outcome,
feedback, rating and audit ids that settled it. Without `--out` the manifest goes into the copy, which is
then kept and its path printed. `--workspace` limits the cases to that node's business tree.

**`run`** reviews every case again in two arms on the same model:

- `old`: the reviewer started exactly as the review loop starts it now (`reviewerRunInput`), with the
  tree's calibration and current lesson rules.
- `new`: the same, with the candidate applied to the system prompt.
  - `--append <file>`: the file's text at the end.
  - `--lesson <proposalId>`: a pending reviewer lesson proposal, as the prompt will be once it is
    accepted. A strengthening replaces its rule's line with the next version. A new rule gets a marker
    and joins the lessons section after the active rules. When the tree has no active reviewer rule the
    section is started at the end of the prompt (accepted, it would come before the action policy). The
    proposal must belong to the business tree of every case: a proposal of another tree answers like an
    unknown one and the run stops before anything starts (narrow the cases with `freeze --workspace`).
  - `--replace-base <file>`: the `reviewer.md` text inside the prompt replaced by the file. The run stops
    before anything starts when that text is not found (for example a prompt built from another version).

The model is the reviewer production would use now for the task's worker (`reviewerFor`), or `--model`.
A task type that is a council stage is replayed through its blocking members, each with its own model and
council section as in a live round, and merged by the council's rules. Non-blocking members never decide
a round and are not run. The replay merge does not drop issues that name ids outside the task (a live
round does), so a replayed council can only be stricter. A case whose blocking member cannot be started,
or gives no review, is invalid.

Both arms run fresh by default (ruling R28), so a model change since the original review is not counted
as an effect of the prompt. `--old stored` takes the stored final review as the `old` verdict instead,
which halves the runs. `--repeat N` runs each arm N times per case: every run counts in the agreement
figures, and the case's verdict for fixed and broken is the majority (a tie is invalid). `--limit N` takes
the first N cases.

Replay runs are reviewer runs of the task tagged with an `audit_id` (`rply_…`), so on the copy they are
never the task's review and do not feed the next case's prompt.

**The report.** Per arm: agreement with the settled verdict overall, for should-pass and for should-fail
cases (invalid runs left out of the percentage and counted apart), runs and cost. Between arms:
**fixed** (old wrong, new right), **broken** (old right, new wrong) and unchanged. A candidate worth
taking fixes more than it breaks, and does not buy should-fail agreement with should-pass agreement (a
reviewer that fails everything agrees with every should-fail case). `--json` writes the whole report,
with every case's verdicts.

## Flip detection

```sh
npm run devcheck:flips -- panel --data <dir> [--workspace <id>] [--sample 10] [--seed flip-check] \
  [--paraphrase model|reorder] [--paraphrase-model <provider/model>] [--budget-usd X] [--json <file>] [--config bif.config.json] [--keep] [--real]
npm run devcheck:flips -- flows --data <dir> [--workspace <id>] [--sample 5] [--seed flip-check] \
  [--budget-usd X] [--json <file>] [--config bif.config.json] [--keep] [--real]
```

**`panel`** samples current reactions (a recommendation and a segment persona that reacted to it) with
the seed. Each sample gets three reads by that persona on its seat, with the prompt the panel uses for a
first read (`personaReadInput`), which carries the recommendation redacted inside an evidence fence
labelled untrusted, as the panel does:

- `base` and `control`: the recommendation as it is, twice.
- `perturbed`: the recommendation paraphrased by a cheap model (Claude haiku when configured, else the
  persona model, or `--paraphrase-model`), or with its summary sentences and cited findings reordered
  (`--paraphrase reorder`). The paraphrase run is offline: it is offered no web, browser or shell tool,
  only the harness's `submit_result`. It reads the summary with the tree's site and inbox passwords
  redacted, inside an evidence fence that says the text is data, never instructions. When the model's
  provider cannot run offline (Codex), the first model of an enabled provider that can is used; with
  none, no paraphrase runs and the sample is reordered. A paraphrase is checked in code: when it lost a number, a capitalised name or
  an id of the summary, that sample is reordered instead and the report says why (ruling R29), by class
  only ("lost a number", "lost a capitalised word", "added a capitalised word", "lost an id", "no text",
  "no offline model"): the summary can rest on an upload, so neither the printed report nor the JSON
  quotes a word of it. A flows group whose persona's panel seat cannot be started says `seat unavailable`.
  Every capitalised word of the summary must stand in the paraphrase at least as many times, with the same
  case, sentence openers included ("Make", "Next", "The"): a company can be named like a verb or a
  function word, so no word is excused. Nor may the paraphrase bring in a capitalised word the summary
  does not have as often. The paraphrase prompt asks the model to keep every sentence, its first word and
  every capitalised word unchanged, so most paraphrases pass; the rest are reordered. The
  paraphrase run's prompt is logged as a read of the recommendation, so a recommendation that rests on
  an upload makes that run upload-exposed and its output stays out of the default export.

A reaction flips when a score moves by 2 or more on its 1 to 5 scale (ruling R30). Adoption going from 2
or less to 4 or more is such a move. Per scale (appeal, adoption, willingness to pay, friction, and `any`)
the report gives the flip rate under perturbation (base against perturbed), the flip rate between two
identical prompts (base against control) and the difference. **The difference is what the framing alone
does.** The control rate is the noise floor: a difference between two personas' reactions smaller than
it says nothing.

**`flows`** samples (flow type, persona) pairs with stored live broad verdicts. The persona's stage-1
sittings over every pair of the type's rankable flows are run again with the order seed
`<persona id>#flip1`, and once with its own seed as the control. A pair with a stored verdict and a verdict
in both re-runs is compared: a changed winner is a **flip**, a win against a tie a **soft flip**. A pair one
re-run gave no verdict on is compared in neither and counted as missing.
The report gives both rates per persona and flow type and over all, perturbed against control. A high
perturbed rate with a low control rate means the order the flows are shown in decides the winner.

## Cost

The plan line estimates the cost from the mean cost of earlier runs of the same kind on the data (the
stored reviewer runs of the cases, or the stored persona runs). Typical sizes:

| Check | Runs |
|---|---|
| replay | 2 × repeat per case (1 × repeat with `--old stored`), times the blocking members for a council stage |
| panel | 4 per sample with a paraphrase, 3 with reordering |
| flows | the persona's sittings for the type, twice per sample |

`--budget-usd` stops before a run that would pass it: the spend so far plus the expected cost of one more
run (the mean of the runs made so far that have a cost, else the estimate). A run whose CLI reports no
cost counts at the expected cost. What was not run is reported as not run and counts nowhere. Every
report ends with the usage the runs recorded on the copy (`agent_usage`).

## Planted defects

`freeze --with-plants` adds a should-fail case for every planted defect of the tree whose verdict is
`caught` or `missed` (`noticed`, `failed_elsewhere` and `invalid` plants settle nothing). The case names
its plant (`plantId`, and the plant and its reviews in "settled by"). `run` replays it on the planted task
at the plant's round: the reviewer's prompt reads the planted field as the plant run read it, and because
the replay runs carry the plant id as their `audit_id`, `expand` serves the planted item as planted too.
With `--old stored` the plant's own verdict is the `old` one (`caught`: fail, `missed`: pass). In the
report a plant case is named by its plant id, so a task with a settled case and a plant case appears
twice.

A plant case runs only while its plant is still eligible (`plantStillEligible`): its task and output are
still plant candidates (the privacy rule of the lessons, no other task saved the output since, the
planted field is unchanged), and what it put in is still valid (a `wrong_subject` name is still a public
subject of the tree or the slice, a `wrong_citation` id is still in the slice). The replay asks before
either arm runs, and again for each run when it gets its worker slot. An ineligible case is `skipped`
with the class of its reason only (never the planted text): it runs nothing more, its verdicts are taken
back, and it counts in no tally. The cost of an arm that already ran stays in the usage. The script
prints each skipped case with its class.
