/**
 * Hash router: `#/`, `#/settings`, `#/feedback`, `#/w/<workspaceId>/<page>`, and `#/w/<workspaceId>/<page>/<more…>`
 * for one thing on a page (`path`; the Research page reads `<runId>/<taskId>`, one task; Recommendations
 * reads `<recommendationId>`, the one shown).
 *
 * The page slugs never change (links and bookmarks from before the redesign keep working); the labels and
 * groups are the information architecture of docs/ui/information-architecture.md.
 */
import { useEffect, useState } from 'react';

/** Navigation groups, in the order the rail shows them. */
export const PAGE_GROUPS = [
  { group: 'answer', label: 'Answer' },
  { group: 'evidence', label: 'Evidence' },
  { group: 'review', label: 'Your review' },
  { group: 'research', label: 'Research' },
  { group: 'system', label: 'System' },
] as const;

export type PageGroup = (typeof PAGE_GROUPS)[number]['group'];

export const WORKSPACE_PAGES = [
  { page: 'strategy', label: 'Recommendations', group: 'answer', blurb: 'What to do, in priority order, with the evidence behind each.' },
  { page: 'findings', label: 'Findings', group: 'evidence', blurb: 'Single facts with their evidence, and what is going well and badly.' },
  { page: 'competitors', label: 'Competitors', group: 'evidence', blurb: 'Who you compete with, rated area by area.' },
  { page: 'flows', label: 'Flows', group: 'evidence', blurb: 'Journeys such as signing up or paying, walked and ranked.' }, // flow records and flow ranking
  { page: 'personas', label: 'Personas', group: 'evidence', blurb: 'Customer segments built from evidence.' },
  { page: 'stakeholders', label: 'Stakeholders', group: 'evidence', blurb: 'People and teams whose approval a change needs.' }, // stakeholder personas
  { page: 'knowledge', label: 'Knowledge', group: 'evidence', blurb: 'Search everything this part of the business knows.' }, // knowledge store KS-7
  { page: 'review', label: 'Review queue', group: 'review', blurb: 'Rate what the agents produced and check items whose evidence changed.' },
  { page: 'decisions', label: 'Decision log', group: 'review', blurb: 'Every decision, your feedback, calibration and the export.' },
  { page: 'lessons', label: 'Lessons', group: 'review', blurb: 'Rules and changes BIF proposes to learn from your feedback.' }, // learning loop WP-E
  { page: 'you', label: 'About you', group: 'review', blurb: 'What BIF believes you care about. You decide every line.' }, // user persona
  { page: 'interview', label: 'Interview', group: 'research', blurb: 'Describe the business and upload files.' },
  { page: 'research', label: 'Runs & tasks', group: 'research', blurb: 'Start research, follow its tasks and see what changed.' },
  { page: 'schedule', label: 'Schedule', group: 'research', blurb: 'Repeat research on a schedule.' },
  { page: 'map', label: 'Business map', group: 'research', blurb: 'The parts of the business and the proposals to add more.' },
  { page: 'usage', label: 'Usage & prompts', group: 'system', blurb: 'Cost per run and the instructions each agent ran with.' }, // learning loop WP-B
  { page: 'metrics', label: 'Metrics', group: 'system', blurb: 'Quality and cost over time.' }, // learning loop WP-G
  { page: 'experiments', label: 'Audits & experiments', group: 'system', blurb: 'Re-check reviews, compare versions and see planted defects.' }, // learning loop WP-F
] as const satisfies ReadonlyArray<{ page: string; label: string; group: PageGroup; blurb: string }>;

export type WorkspacePage = (typeof WORKSPACE_PAGES)[number]['page'];

/** Where a workspace opens: the answer. */
export const HOME_PAGE: WorkspacePage = 'strategy';

export const pageInfo = (page: WorkspacePage) => WORKSPACE_PAGES.find((p) => p.page === page)!;

export type Route =
  | { name: 'workspaces' }
  | { name: 'settings' }
  | { name: 'feedback' }
  | { name: 'workspace'; wsId: string; page: WorkspacePage; path?: string[] };

const PAGES = new Set<string>(WORKSPACE_PAGES.map((p) => p.page));

export function parseRoute(hash: string): Route {
  const parts = hash.replace(/^#\/?/, '').split('/').filter(Boolean).map(decodeURIComponent);
  if (parts[0] === 'settings') return { name: 'settings' };
  if (parts[0] === 'feedback') return { name: 'feedback' };
  if (parts[0] === 'w' && parts[1]) {
    const page = parts[2] && PAGES.has(parts[2]) ? (parts[2] as WorkspacePage) : HOME_PAGE;
    const path = page === parts[2] ? parts.slice(3) : [];
    return { name: 'workspace', wsId: parts[1], page, ...(path.length ? { path } : {}) };
  }
  return { name: 'workspaces' };
}

export function href(route: Route): string {
  switch (route.name) {
    case 'workspaces':
      return '#/';
    case 'settings':
      return '#/settings';
    case 'feedback':
      return '#/feedback';
    case 'workspace':
      return `#/w/${encodeURIComponent(route.wsId)}/${route.page}${(route.path ?? []).map((x) => `/${encodeURIComponent(x)}`).join('')}`;
  }
}

export const workspaceHref = (wsId: string, page: WorkspacePage = HOME_PAGE, ...path: string[]) =>
  href({ name: 'workspace', wsId, page, ...(path.length ? { path } : {}) });

export function useHashRoute(): Route {
  const [route, setRoute] = useState(() => parseRoute(window.location.hash));
  useEffect(() => {
    const onChange = () => setRoute(parseRoute(window.location.hash));
    window.addEventListener('hashchange', onChange);
    return () => window.removeEventListener('hashchange', onChange);
  }, []);
  return route;
}
