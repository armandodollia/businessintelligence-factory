# Product

<!-- impeccable:product-schema 1 -->

Written on 2026-12-02 during the UI redesign, without an interview: the owner asked not to be asked
until the work was done. Every fact here comes from README.md, docs/ and the owner's brief for the
redesign. Lines marked *(inferred)* are my reading of those sources, not something the owner said.

## Platform

web

## Users

One owner of a business (in practice the developer of BIF, researching their own solo product), working
alone at a desktop on their own computer. The owner starts research, leaves it running for hours, then comes
back to read what it produced, check it, and correct it. The owner is technical but not a market researcher.
*(inferred)* Most visits are "what did it find, and can I trust it", not "operate the machine".

Beta testers run the packaged desktop app on macOS and Windows and are not developers
(docs/beta-testers.md).

## Product Purpose

BIF researches a business with a team of AI agents. Every result is checked by a separate reviewer
against stored evidence, and what holds up becomes ranked recommendations, each citing the findings
behind it. The owner stays in charge: they review, rate, include or exclude, and their reactions make the next
round better.

Success for the web app: the owner can open a workspace and reach the answer (the ranked
recommendations) at once, follow any recommendation to its findings and their evidence in one or two
clicks, and always tell verified work from unverified, simulated or withheld work.

## Positioning

Evidence first. A finding without stored evidence does not exist, quotes are checked against stored
text, every result is reviewed by a different agent (or a council), and simulated reactions (personas,
stakeholders) are always shown apart from evidence and never change priority by default.

## Operating Context

- Runs on 127.0.0.1 only, no login, one local Node server with a SQLite store. The web app is React +
  Vite (web/src), built to web/dist and served by the same server.
- Long research runs (one finished run has about 150 tasks, 23 current recommendations, council
  tables and persona panel reads). The owner reads results days later.
- Agents ask the owner for approvals, logins and multiple-choice answers through a "Waiting on you"
  banner.
- Workspaces form a business tree (company, division, slice). Data never crosses business trees.

## Capabilities and Constraints

- Pages today, in five groups: Answer (Recommendations), Evidence (Findings, Competitors, Flows, Personas,
  Stakeholders, Knowledge), Your review (Review queue, Decision log, Lessons, About you), Research
  (Interview, Runs & tasks, Schedule, Business map) and System (Usage & prompts, Metrics, Audits &
  experiments), plus the workspace list, Settings and Send feedback (docs/ui/information-architecture.md).
- The HTTP API and data schema are fixed for UI work. A UI change keeps every API contract.
- Markings that must stay visible: verified, unverified, failed, superseded, simulated, withheld while
  research is private, evidence changed, rests on uploaded material, non-blocking council member.
- The theme is one JSON file loaded at runtime (docs/ui/theming.md).

## Brand Commitments

- Name: Business Intelligence Factory, short BIF. Icon: assets/icon.svg.
- Voice: plain English, short sentences, no hype, no em dashes or semicolons (the owner's voice
  rules). Labels name the actual thing.

## Evidence on Hand

Real data: the copied research run for "Reframe (FilmSimStudio)". No testimonials, customers or
benchmarks exist and none may be invented in the UI.

## Product Principles

1. The answer first: ranked recommendations are the front door of a workspace.
2. Evidence is one click away: every claim links to the findings and evidence behind it.
3. Honest markings: unverified, simulated and withheld are never styled like verified facts.
4. The owner decides: every include, rating and correction stays reachable where the item is read.
5. Machine-room pages (usage, metrics, audits, schedule) stay available but never crowd the answer.

## Accessibility & Inclusion

*(inferred)* WCAG 2.2 AA contrast in both themes, full keyboard use, visible focus, status never shown
by colour alone (always a word), reduced motion respected.
