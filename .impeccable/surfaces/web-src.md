---
version: 1
slug: "web-src"
primary_target: "web/src"
related_targets: []
---

# Surface brief: BIF web app (web/src)

Scope: the whole workspace app (shell, navigation, every page). Mode: Operate.
Audience and job: one owner reading what a finished research run produced, checking it and correcting it; also starting runs and answering agent questions.
Proof and content: the real data of the run (recommendations, findings, evidence, council tables, persona and stakeholder reads). No invented claims.
Constraints: API and data schema fixed; every capability of the old UI kept; one runtime theme JSON is the only home of every token; markings (verified, unverified, failed, superseded, simulated, withheld, evidence changed, upload-derived) always readable without colour.
Decided without the owner (the owner asked not to be asked): roll taken unattended, assigned direction built.

## Direction contract

THESIS: A workspace reads like a surveyed map sheet of the business. The answer (ranked recommendations) is the sheet itself and every claim on it can be walked back along a surveyed route to its evidence. It refuses the category default of a flat tab strip over white cards and a blue accent.

OWN-WORLD: Survey sheet. Paper ground, slightly warm. Ink near-black. A deep sheet-blue rail for navigation. Water blue for actions and links, woodland green for verified, contour amber for unverified and changed, survey red for failed, overlay violet for anything simulated, hatched grey for withheld. Hairline rules, 4px grid, small radii, humanist system sans, tabular figures, mono only for ids. A legend in the rail keys every mark.

STORY: The owner opens a workspace and lands on the ranked recommendations. They pick one, read why it ranks there, walk its route of findings to their screenshots and pages, see the simulated reactions in their own violet overlay, and correct or rate anything in place. Anything waiting on them is at the top of every page.

FIRST VIEWPORT: Left, a 248px sheet-blue rail: workspace name, then grouped navigation (Answer, Evidence, Your review, Research, System) with counts, legend at the foot. Main: page title row with the run status, then a two-pane layout: ranked list (rank, title, priority bar figure, marks) at 40%, the selected recommendation at 60% with its route of findings. The "Waiting on you" strip sits above the title when present.

FORM: candidate 7 of 7 (topographic survey sheet with legend and surveyed routes), seed:da40a47be1df21e5. Signature move: the evidence trail drawn as a surveyed route, solid where a waypoint is verified, dashed where it is not, each waypoint opening its evidence. Raises: from the centre-rail reference setting (declined), states are printed marks with their own shapes, never colour alone. From the midnight transit diagram (competitive), the chosen route burns brightest and the rest of the list recedes. From the split-flap concourse (declined), columns never move and a state change restyles a row in place. From the cassette j-card (declined), figures sit right-aligned in tabular numerals. From the Crouwel grid specimen (declined), one 4px armature everything snaps to. From the metro tiles (declined), chrome deleted where type can carry the hierarchy: lists are rows and hairlines, not boxed cards.

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance
