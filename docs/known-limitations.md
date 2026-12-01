# Known limitations

- **OpenCode is unverified end to end.** No live OpenCode run has succeeded yet. See
  [smoke-results.md](smoke-results.md).
- **OpenCode rate limits can hang a run until `limits.idleTimeoutMs`.** On the free tier OpenCode
  retries 429s internally without printing anything to stdout (stderr output is not guaranteed). So
  the idle watchdog ends the run (default 10 minutes), the run is marked failed (not rate-limit
  retried) and the task's one retry applies. Rate-limit text that OpenCode does print on stderr is
  detected, but it does not shorten the hang. Lower `idleTimeoutMs` if you use OpenCode's free tier.
- **Offline runs need a provider that can run offline.** Codex refuses offline runs. So reads by own
  stakeholders and former colleagues, learning runs for those personas, the run that combines a
  former colleague's two layers and the user persona's learning run go to Claude or OpenCode. With
  neither enabled they are skipped and a harness decision records why (see
  [stakeholders.md](stakeholders.md)); the server also warns at start-up. Own-stakeholder research
  itself is not offline and runs on any provider.
- **Claude runs inherit your global Claude Code hooks and plugins**; isolating them breaks OAuth (see
  [setup.md](setup.md#agent-cli-isolation)). They also see your agents (through the sub-agent tool),
  output style and global `CLAUDE.md`. The skill tool is not offered.
- **OpenCode keeps its sessions outside the data folder** (prompts, page and upload text included), in
  its own data folder, beyond BIF's retention and the feedback-bundle rules (see
  [data-storage.md](data-storage.md#what-the-agent-clis-keep-outside-the-data-folder)).
- **What a Claude run leaves outside the data folder stays until the run ends**, or after a crash until
  BIF starts again: results too large to return inline and shell output, in your Claude folder and
  Claude Code's temp folder. A run stopped by force (SIGKILL without a polite stop) also leaves a snapshot
  of your shell settings and a session entry, which BIF does not remove (see
  [data-storage.md](data-storage.md#what-the-agent-clis-keep-outside-the-data-folder)).
- **OpenCode runs see your global `~/.claude/CLAUDE.md` and your skills** in `~/.claude/skills` and
  `~/.agents/skills`, and the skills in any `.claude` or `.agents` folder between a run's folder and
  the root of a repository that contains the data folder (from its code; not checked with a live
  run).
- **Social browsing reads through your own accounts.** A site's terms may forbid automated access even
  when you are logged in as yourself; pacing lowers the chance of a bot check but does not remove it (see
  [setup.md](setup.md#the-risk-you-take)).
- **Social browsing reads less than you would.** No click reaches the page, so "See more", "Show
  replies" and other buttons that unfold text are never pressed: collapsed text stays unread, and the
  agent records it as a gap. A page whose content needs a click to load is not covered.
- **What a social page shows still reaches the model provider.** The proxy drops the page's banner,
  navigation and side areas (your name, notifications, groups) from snapshots, but the content of the
  page itself, which can name you (your own posts, replies to you), goes to the run's provider.
- **The proxy finds your own areas by their accessibility roles.** A site that puts your name or
  notifications outside a banner, navigation or side landmark shows them in snapshots.
- **A social page is read only as an accessibility snapshot.** Images, text a site keeps out of its
  accessibility tree, embedded frames (a video or a post embedded from elsewhere) and text that runs over
  several lines of a snapshot node are not read. One call returns at most 20,000 characters; a part read
  by a ref after the page was reloaded or moved is refused, and needs a new full snapshot.
- **A social run that never wrote its clean end stays private.** A run that was cut off (a crash, a kill,
  a CLI that closed the proxy by force) keeps the owner-session flag set, even when it served nothing.
- **Popups are not watched.** A page cannot open a new tab without a click in Chrome's default
  settings, and no click is sent; a tab a page opens anyway is not listed or read by the agent.
- **The research browser's block of the social sites is Playwright's** (`--blocked-origins`), which it
  documents as no security boundary: it does not follow redirects.
- **Claude's web fetch is denied for the social sites by rule** (`WebFetch(domain:…)`, with
  `--dangerously-skip-permissions`); that the rule holds in that mode is not checked with a live run.
  Social runs do not depend on it: they get no sub-agents, the only way Claude Code 2.1.332 offers web
  fetch. Codex and OpenCode runs that are not social can still fetch a social site with their own web
  tools; only the prompt keeps them off.
- **Browser MCP is open to any program that runs as you (accepted for now).** Once the extension is
  paired, its daemon takes commands from any local program that reads its token in `~/.browsermcp`. A
  social run cannot reach it around the proxy (only ToolSearch among the built-in tools, no research browser), but any other
  run with a shell (every Codex run, Claude runs that are not social) could start Browser MCP itself and
  use your Chrome as you; only its prompt keeps it off. This was accepted for this version because social
  browsing is off by default and shell runs already act as you; the follow-up is to sandbox those shells
  (no access to `~/.browsermcp` or to the daemon's port). See [setup.md](setup.md#the-risk-you-take).
- **The redirector and account-page lists are lists.** A redirector or a page that changes your account
  by being opened that is not on them (`REDIRECTORS`, `STATE_CHANGING_SEGMENTS` in `proxy.mjs`) is opened;
  where it lands is still checked, and off the social sites it is left at once.
- **Social browsing needs `npx`** to start the pinned Browser MCP server. The packaged desktop app does not
  ship it, and it is not checked on Windows.
- **Config changes** to worker and browser limits (`browser.social` too) and the port need a restart. (`BIF_DATA_DIR` and
  `PORT` overrides are runtime-only and are not written into `bif.config.json` when you save
  settings.)
- **Rate-limit back-off holds the worker slot** while waiting (up to 15 minutes per wait; base 30
  seconds, at most 6 attempts).
- **A council round that failed because a member was unavailable is not a review.** Re-running the
  task from its escalation redoes the work; it does not only review the existing result again (see
  [council.md](council.md#when-a-member-is-unavailable)).
- **"What changed" only compares screenshots that findings, confirmations and flow steps cite.**
- **Step expectations are written by the worker** that walks the flow, before it acts, and BIF does
  not check that it wrote them in that order (see [flows.md](flows.md#expected-vs-seen)).
- **Evidence-changed flags cover direct citers only**: an item that cites a flagged item (a persona's
  reaction to a flagged recommendation, say) is not flagged on its own (see
  [knowledge-store.md](knowledge-store.md#evidence-changed-flags)).
- **A plant run's prompt file holds the planted defect** until retention removes the run's files. The
  run is tagged and left out of the export, the event stream and the decision lists, but the file is
  on disk like any other run's (see [learning.md](learning.md#planted-defect-audits)).
- **User, scheduler and calibration decisions** are stored as orchestrator decisions with
  `payload.actor` telling them apart. User decisions (weight changes, prompt patch approvals and
  calibration reverts) record your `user.id` as the run id. Approvals and reverts also record the
  role's resulting prompt version (worker / synthesizer: the base worker prompt without task-type
  extras; persona: the persona calibration appendix).
- **Local only, no authentication.** Any other program on your machine can still call the API. What
  the server does refuse is in [privacy-and-export.md](privacy-and-export.md#local-only-server).
- **Hiding is not isolation on disk.** An agent with shell access can read files under the data
  directory (see [stakeholders.md](stakeholders.md#isolation)).
- **Export paraphrase gap.** Uncited text paraphrased from an upload-exposed output and carried on two
  tasks later is not caught (see [privacy-and-export.md](privacy-and-export.md#export-and-uploads)).

Review-gate history and open items per section:
[superpowers/verify-log.md](superpowers/verify-log.md).
- **The export leaves out upload text only where BIF recorded the read.** An item counts as
  upload-derived when a run that wrote it was recorded reading upload text (its prompt reads and the
  pieces it was served). A path that reaches upload text without a recorded read lets the item into
  the default export. The development council kept finding such paths late (each one found is fixed and
  tested), so treat the export as best effort and check a bundle before you share it outside. Known
  gap: flow types and checklist questions have no upload provenance, so a definition written by a run
  that read an upload is not flagged (see [feedback-bundle.md](feedback-bundle.md#what-no-bundle-holds)).
