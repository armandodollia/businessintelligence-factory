/**
 * Hash router: `#/`, `#/settings`, `#/feedback`, `#/w/<workspaceId>/<page>`, and `#/w/<workspaceId>/<page>/<more…>`
 * for one thing on a page (`path`; the Research page reads `<runId>/<taskId>`, one task).
 */
import { useEffect, useState } from 'react';

export const WORKSPACE_PAGES = [
  { page: 'map', label: 'Business map' },
  { page: 'interview', label: 'Interview' },
  { page: 'personas', label: 'Audience & Personas' },
  { page: 'stakeholders', label: 'Stakeholders' }, // stakeholder personas
  { page: 'research', label: 'Research' },
  { page: 'findings', label: 'Findings & Evidence' },
  { page: 'competitors', label: 'Competitors' },
  { page: 'flows', label: 'Flows' }, // flow records and flow ranking
  { page: 'strategy', label: 'Strategy' },
  { page: 'review', label: 'Review queue' },
  { page: 'decisions', label: 'Decision log' },
  { page: 'schedule', label: 'Schedule' },
  { page: 'usage', label: 'Usage & prompts' }, // learning loop WP-B
  { page: 'knowledge', label: 'Knowledge' }, // knowledge store KS-7
  { page: 'lessons', label: 'Lessons' }, // learning loop WP-E
  { page: 'experiments', label: 'Audits & experiments' }, // learning loop WP-F
  { page: 'metrics', label: 'Metrics' }, // learning loop WP-G
  { page: 'you', label: 'You' }, // user persona
] as const;

export type WorkspacePage = (typeof WORKSPACE_PAGES)[number]['page'];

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
    const page = parts[2] && PAGES.has(parts[2]) ? (parts[2] as WorkspacePage) : 'map';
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

export const workspaceHref = (wsId: string, page: WorkspacePage = 'map', ...path: string[]) =>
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
