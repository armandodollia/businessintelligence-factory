// @vitest-environment jsdom
/** The shell and its information architecture (docs/ui/information-architecture.md). */
import { act, cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetRatingIndexes } from '../../web/src/logic/hooks.js';
import { HOME_PAGE, PAGE_GROUPS, parseRoute, WORKSPACE_PAGES, workspaceHref } from '../../web/src/logic/router.js';
import { applyTheme, DEFAULT_THEME } from '../../web/src/logic/theme.js';
import { App } from '../../web/src/views/App.js';

let pending: unknown[] = [];
let findings: unknown[] = [];
const finding = (id: string, status = 'verified') => ({ id, workspaceId: 'ws_1', runId: 'r', taskId: 't', subject: 'S', claim: `claim ${id}`, criteria: {}, evidence: ['art_1'], status, createdAt: '' });
let metaCalls = 0;
let workspaces: unknown[] = [];
let runs: unknown[] = [];
let recs: unknown[] = [];
/** The tree findings answer (the evidence trail): a list, or a status code to fail with, or a promise still pending. */
let treeFindings: unknown[] | number | 'pending' = [];
const rec = (id: string, extra: Record<string, unknown> = {}) => ({
  id, workspaceId: 'ws_1', title: `Title ${id}`, summary: 's', criteria: {}, findingIds: [], personaFeedback: [], priority: 3, createdAt: '', status: 'verified', ...extra,
});

beforeEach(() => {
  pending = [];
  findings = [finding('f1'), finding('f2')];
  metaCalls = 0;
  workspaces = [{ id: 'ws_1', name: 'Acme', sector: 'saas', createdAt: '' }];
  runs = [];
  recs = [];
  treeFindings = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string) => {
      const url = new URL(String(input), 'http://localhost');
      const path = url.pathname;
      if (path.endsWith('/findings') && url.searchParams.get('scope') === 'tree') {
        if (treeFindings === 'pending') return new Promise<Response>(() => {});
        if (typeof treeFindings === 'number') return new Response(JSON.stringify({ error: 'store busy' }), { status: treeFindings });
        return new Response(JSON.stringify(treeFindings));
      }
      const body =
        path === '/api/workspaces'
          ? workspaces
          : path.endsWith('/runs')
            ? runs
          : path.endsWith('/recommendations')
            ? recs
          : path.endsWith('/requests')
            ? pending
            : path.endsWith('/findings')
              ? findings
              : path.endsWith('/meta')
                ? (metaCalls++, { id: 'art_1', workspaceId: 'ws_1', kind: 'page_snapshot', mime: 'text/html', path: 'p', sha256: 'x', title: 'A page', createdAt: '' })
              : path === '/api/config'
                ? { scoring: { personaWeight: 0, weights: {} } }
                : path.endsWith('/calibration')
                  ? { byCriterion: [] }
                  : [];
      return new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
    }),
  );
  vi.stubGlobal('EventSource', class { addEventListener() {} removeEventListener() {} close() {} });
});
afterEach(() => {
  cleanup();
  resetRatingIndexes();
  vi.unstubAllGlobals();
  window.location.hash = '';
});

describe('routes', () => {
  it('opens a workspace on its recommendations (the answer)', () => {
    expect(HOME_PAGE).toBe('strategy');
    expect(parseRoute('#/w/ws_1')).toEqual({ name: 'workspace', wsId: 'ws_1', page: 'strategy' });
    expect(parseRoute('#/w/ws_1/nonsense')).toEqual({ name: 'workspace', wsId: 'ws_1', page: 'strategy' });
  });

  it('keeps every page slug from before the redesign, so old links and bookmarks still work', () => {
    const before = ['map', 'interview', 'personas', 'stakeholders', 'research', 'findings', 'competitors', 'flows', 'strategy', 'review', 'decisions', 'schedule', 'usage', 'knowledge', 'lessons', 'experiments', 'metrics', 'you'];
    expect(WORKSPACE_PAGES.map((p) => p.page).sort()).toEqual([...before].sort());
    for (const page of before) expect(parseRoute(`#/w/ws_1/${page}`)).toEqual({ name: 'workspace', wsId: 'ws_1', page });
  });

  it('links one recommendation and one finding', () => {
    expect(workspaceHref('ws_1', 'strategy', 'rc_1')).toBe('#/w/ws_1/strategy/rc_1');
    expect(parseRoute('#/w/ws_1/findings/f1')).toEqual({ name: 'workspace', wsId: 'ws_1', page: 'findings', path: ['f1'] });
  });

  it('puts every page in exactly one known group, the answer first', () => {
    const groups = PAGE_GROUPS.map((g) => g.group);
    for (const p of WORKSPACE_PAGES) expect(groups).toContain(p.group);
    expect(WORKSPACE_PAGES.filter((p) => p.group === 'answer').map((p) => p.page)).toEqual(['strategy']);
    expect(groups[0]).toBe('answer');
  });
});

describe('the rail', () => {
  it('lists the pages of a workspace in their groups and marks the current one', async () => {
    window.location.hash = '#/w/ws_1/competitors';
    render(<App />);
    const rail = screen.getByRole('navigation', { name: 'Main' });
    for (const g of PAGE_GROUPS) {
      const group = within(rail).getByRole('group', { name: g.label });
      const labels = within(group).getAllByRole('link').map((a) => a.textContent);
      expect(labels).toEqual(WORKSPACE_PAGES.filter((p) => p.group === g.group).map((p) => p.label));
    }
    expect(within(rail).getByRole('link', { name: 'Competitors' }).getAttribute('aria-current')).toBe('page');
    expect(within(rail).getByRole('link', { name: 'Findings' }).getAttribute('aria-current')).toBeNull();
    expect(await within(rail).findByText(/Acme/)).toBeTruthy();
  });

  it('titles the page from the same list the rail reads', () => {
    window.location.hash = '#/w/ws_1/you';
    render(<App />);
    expect(screen.getByRole('heading', { level: 1, name: 'About you' })).toBeTruthy();
  });

  it('shows the "Waiting on you" count and takes the owner to the banner', async () => {
    pending = [{ id: 'rq_1', workspaceId: 'ws_1', agentRunId: 'a', kind: 'approval', site: 'x.com', details: 'Approve?', status: 'pending', createdAt: '' }];
    window.location.hash = '#/w/ws_1/findings';
    render(<App />);
    const button = await screen.findByRole('button', { name: 'Waiting on you: 1' });
    const banner = await screen.findByRole('heading', { name: 'Waiting on you (1)' });
    const scrolled = vi.fn();
    (banner.closest('section') as HTMLElement).scrollIntoView = scrolled;
    await act(async () => button.click());
    expect(scrolled).toHaveBeenCalled();
    expect(document.activeElement).toBe(banner.closest('section'));
    // The hash stays the page's: the button is not a link.
    expect(window.location.hash).toBe('#/w/ws_1/findings');
  });

  it('shows no count when nothing waits', async () => {
    window.location.hash = '#/w/ws_1/findings';
    render(<App />);
    await screen.findByText('claim f1');
    expect(screen.queryByRole('button', { name: /Waiting on you/ })).toBeNull();
  });

  it('opens and closes the narrow-screen menu, and closes it on navigation', async () => {
    window.location.hash = '#/w/ws_1/findings';
    const { container } = render(<App />);
    const menu = screen.getByRole('button', { name: 'Menu' });
    await act(async () => menu.click());
    expect(menu.getAttribute('aria-expanded')).toBe('true');
    expect(container.querySelector('.app')!.className).toContain('menu-open');
    await act(async () => {
      window.location.hash = '#/w/ws_1/competitors';
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });
    expect(menu.getAttribute('aria-expanded')).toBe('false');
  });
});

describe('a finding link', () => {
  it('scrolls to the finding and marks it', async () => {
    const scrolled = vi.fn();
    Element.prototype.scrollIntoView = scrolled;
    window.location.hash = '#/w/ws_1/findings/f2';
    render(<App />);
    const card = (await screen.findByText('claim f2')).closest('.card')!;
    expect(card.className).toContain('focus');
    expect((await screen.findByText('claim f1')).closest('.card')!.className).not.toContain('focus');
    expect(scrolled).toHaveBeenCalled();
  });
});

describe('the Findings list of a full run', () => {
  const many = () => Array.from({ length: 120 }, (_, i) => finding(`f${i + 1}`, i % 3 === 0 ? 'unverified' : 'verified'));

  it('shows 50 at a time and reads no evidence until one is opened', async () => {
    findings = many();
    window.location.hash = '#/w/ws_1/findings';
    render(<App />);
    expect(await screen.findByText('claim f50')).toBeTruthy();
    expect(screen.queryByText('claim f51')).toBeNull();
    expect(metaCalls).toBe(0);
    await act(async () => screen.getByRole('button', { name: 'Show 50 more' }).click());
    expect(screen.getByText('claim f100')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Show 20 more' })).toBeTruthy();
    await act(async () => screen.getAllByText('Evidence (1)')[0]!.click());
    expect(await screen.findByText('A page')).toBeTruthy();
    expect(metaCalls).toBe(1);
  });

  it('filters by status and searches the claims, with counts', async () => {
    findings = many();
    window.location.hash = '#/w/ws_1/findings';
    render(<App />);
    await screen.findByText('claim f1');
    await act(async () => screen.getByRole('button', { name: 'Not verified (40)' }).click());
    expect(screen.queryByText('claim f2')).toBeNull();
    expect(screen.getByText('claim f4')).toBeTruthy();
    await act(async () => {
      const search = screen.getByRole('searchbox', { name: 'Search findings' });
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      set.call(search, 'claim f118');
      search.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(screen.getAllByText(/^claim f/).map((e) => e.textContent)).toEqual(['claim f118']);
    await act(async () => {
      const search = screen.getByRole('searchbox', { name: 'Search findings' });
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      set.call(search, 'nothing like it');
      search.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(screen.getByText('No finding matches. Clear the search or pick another filter.')).toBeTruthy();
  });

  it('shows a linked finding even when it is past the first 50', async () => {
    findings = many();
    Element.prototype.scrollIntoView = vi.fn();
    window.location.hash = '#/w/ws_1/findings/f97';
    render(<App />);
    const card = (await screen.findByText('claim f97')).closest('.card')!;
    expect(card.className).toContain('focus');
  });
});

const goTo = async (hash: string) =>
  act(async () => {
    window.location.hash = hash;
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  });

describe('the narrow-screen drawer and the skip link', () => {
  it('Escape and Close shut the drawer and give focus back to Menu; opening moves focus into it', async () => {
    window.location.hash = '#/w/ws_1/findings';
    render(<App />);
    const menu = screen.getByRole('button', { name: 'Menu' });
    await act(async () => menu.click());
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Close menu' }));
    await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
    expect(menu.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(menu);
    await act(async () => menu.click());
    await act(async () => screen.getByRole('button', { name: 'Close menu' }).click());
    expect(menu.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(menu);
  });

  it('makes the page behind the open drawer inert, and not otherwise', async () => {
    window.location.hash = '#/w/ws_1/findings';
    const { container } = render(<App />);
    const main = container.querySelector('main') as HTMLElement & { inert?: boolean };
    await act(async () => screen.getByRole('button', { name: 'Menu' }).click());
    expect(main.inert).toBe(true);
    await act(async () => screen.getByRole('button', { name: 'Close menu' }).click());
    expect(main.inert).toBe(false);
  });

  it('closes the drawer on a rail link, even one to the page already open', async () => {
    window.location.hash = '#/w/ws_1/findings';
    render(<App />);
    const menu = screen.getByRole('button', { name: 'Menu' });
    await act(async () => menu.click());
    const current = within(screen.getByRole('navigation', { name: 'Main' })).getByRole('link', { name: 'Findings' });
    await act(async () => current.click());
    expect(menu.getAttribute('aria-expanded')).toBe('false');
  });

  it('closes the drawer before jumping to the "Waiting on you" banner', async () => {
    pending = [{ id: 'rq_1', workspaceId: 'ws_1', agentRunId: 'a', kind: 'approval', site: 'x.com', details: 'Approve?', status: 'pending', createdAt: '' }];
    window.location.hash = '#/w/ws_1/findings';
    render(<App />);
    const menu = screen.getByRole('button', { name: 'Menu' });
    await act(async () => menu.click());
    await act(async () => (screen.getByRole('button', { name: 'Waiting on you: 1' }) as HTMLButtonElement).click());
    expect(menu.getAttribute('aria-expanded')).toBe('false');
  });

  it('the skip link focuses the page and leaves the address alone', async () => {
    window.location.hash = '#/w/ws_1/findings';
    render(<App />);
    await act(async () => screen.getByRole('link', { name: 'Skip to the page' }).click());
    expect(window.location.hash).toBe('#/w/ws_1/findings');
    expect(document.activeElement?.id).toBe('main');
  });
});

describe('the workspace in the rail and the page head', () => {
  it('shows the scope description, and the parent link keeps the page', async () => {
    workspaces = [
      { id: 'ws_root', name: 'Acme', sector: 'saas', createdAt: '' },
      { id: 'ws_1', name: 'Acme EU', sector: 'saas', createdAt: '', parentWorkspaceId: 'ws_root', scope: { level: 'division', name: 'EU', description: 'How to grow in Europe.' } },
    ];
    window.location.hash = '#/w/ws_1/competitors';
    render(<App />);
    const rail = screen.getByRole('navigation', { name: 'Main' });
    expect(await within(rail).findByText('How to grow in Europe.')).toBeTruthy();
    expect(within(rail).getByRole('link', { name: 'Acme' }).getAttribute('href')).toBe('#/w/ws_root/competitors');
  });

  it('shows the research running, or else the last run, linked to that run', async () => {
    runs = [
      { id: 'run_1', workspaceId: 'ws_1', phase: 'market_research', status: 'done', startedAt: '2026-12-01T00:00:00Z', endedAt: '2026-12-01T01:00:00Z' },
      { id: 'run_2', workspaceId: 'ws_1', phase: 'synthesis', status: 'running', startedAt: '2026-12-02T00:00:00Z' },
    ];
    window.location.hash = '#/w/ws_1/findings';
    render(<App />);
    const status = (await screen.findByText('research running')).closest('a')!;
    expect(status.textContent).toMatch(/synthesis, since/);
    expect(status.getAttribute('href')).toBe('#/w/ws_1/research/run_2');
  });

  it('says when no research has run yet', async () => {
    window.location.hash = '#/w/ws_1/findings';
    render(<App />);
    expect(await screen.findByText('No research run yet')).toBeTruthy();
  });
});

describe('which recommendation is shown', () => {
  it('a link to a failed recommendation opens the hidden list and shows that one', async () => {
    recs = [rec('rc_ok'), rec('rc_failed', { status: 'failed' })];
    window.location.hash = '#/w/ws_1/strategy/rc_failed';
    render(<App />);
    expect(await screen.findByRole('heading', { name: 'Title rc_failed' })).toBeTruthy();
    expect((screen.getByLabelText('show hidden recommendations') as HTMLInputElement).checked).toBe(true);
  });

  it('a link to a recommendation that is gone says so and shows no other one', async () => {
    recs = [rec('rc_ok')];
    window.location.hash = '#/w/ws_1/strategy/rc_gone';
    render(<App />);
    expect(await screen.findByText(/This recommendation is not listed any more/)).toBeTruthy();
    expect(screen.queryByRole('article')).toBeNull();
  });

  it('a filter that matches nothing shows no detail of another recommendation', async () => {
    recs = [rec('rc_ok')];
    window.location.hash = '#/w/ws_1/strategy';
    render(<App />);
    await screen.findByRole('article', { name: 'Title rc_ok' });
    await act(async () => screen.getByRole('button', { name: 'Not verified (0)' }).click());
    expect(screen.queryByRole('article')).toBeNull();
    expect(screen.getByText('No recommendation matches. Clear the search or pick another filter.')).toBeTruthy();
  });

  it('moves focus to the picked recommendation, and back to its link on return', async () => {
    recs = [rec('rc_1', { priority: 5 }), rec('rc_2', { priority: 4 })];
    window.location.hash = '#/w/ws_1/strategy';
    render(<App />);
    await screen.findByRole('article', { name: 'Title rc_1' });
    await goTo('#/w/ws_1/strategy/rc_2');
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Title rc_2' }));
    await goTo('#/w/ws_1/strategy');
    expect(document.activeElement?.getAttribute('href')).toBe('#/w/ws_1/strategy/rc_2');
  });
});

describe('the evidence trail while its findings load or fail', () => {
  it('says the findings are loading, not that they are missing', async () => {
    recs = [rec('rc_1', { findingIds: ['f1'] })];
    treeFindings = 'pending';
    window.location.hash = '#/w/ws_1/strategy';
    render(<App />);
    expect(await screen.findByText('Loading the cited findings…')).toBeTruthy();
    expect(screen.queryByText(/not found/)).toBeNull();
  });

  it('shows the error when the findings cannot be read', async () => {
    recs = [rec('rc_1', { findingIds: ['f1'] })];
    treeFindings = 503;
    window.location.hash = '#/w/ws_1/strategy';
    render(<App />);
    expect(await screen.findByText(/Could not load the cited findings/)).toBeTruthy();
    expect(screen.queryByText(/not found/)).toBeNull();
  });

  it('marks a cited finding that does not exist once the findings are read', async () => {
    recs = [rec('rc_1', { findingIds: ['f_gone'] })];
    window.location.hash = '#/w/ws_1/strategy';
    render(<App />);
    expect(await screen.findByText('f_gone (not found)')).toBeTruthy();
  });
});

describe('a finding link while a filter is on', () => {
  it('clears a filter that hides the linked finding, once', async () => {
    findings = [finding('f1'), finding('f2', 'unverified')];
    Element.prototype.scrollIntoView = vi.fn();
    window.location.hash = '#/w/ws_1/findings';
    render(<App />);
    await screen.findByText('claim f1');
    await act(async () => screen.getByRole('button', { name: 'Not verified (1)' }).click());
    expect(screen.queryByText('claim f1')).toBeNull();
    await goTo('#/w/ws_1/findings/f1');
    const card = (await screen.findByText('claim f1')).closest('.card') as HTMLElement;
    expect(card.className).toContain('focus');
    expect(document.activeElement).toBe(card);
    // After the link has landed, the owner's next filter choice holds.
    await act(async () => screen.getByRole('button', { name: 'Not verified (1)' }).click());
    expect(screen.queryByText('claim f1')).toBeNull();
  });
});

/** A media query the test switches: the theme watches it for the narrow breakpoint. */
function controllableViewport(narrow: boolean) {
  const listeners = new Set<(e: { matches: boolean }) => void>();
  const query = {
    matches: narrow,
    addEventListener: (_: string, f: (e: { matches: boolean }) => void) => listeners.add(f),
    removeEventListener: (_: string, f: (e: { matches: boolean }) => void) => listeners.delete(f),
  };
  vi.stubGlobal('matchMedia', () => query);
  window.matchMedia = (() => query) as unknown as typeof window.matchMedia;
  applyTheme(DEFAULT_THEME);
  return (to: boolean) => {
    query.matches = to;
    for (const f of listeners) f({ matches: to });
  };
}

describe('the drawer, round 2', () => {
  it('closes and lifts inert when the layout becomes wide in one step', async () => {
    const setNarrow = controllableViewport(true);
    window.location.hash = '#/w/ws_1/findings';
    const { container } = render(<App />);
    await act(async () => screen.getByRole('button', { name: 'Menu' }).click());
    const main = container.querySelector('main') as HTMLElement & { inert?: boolean };
    expect(main.inert).toBe(true);
    await act(async () => setNarrow(false));
    expect(screen.getByRole('button', { name: 'Menu' }).getAttribute('aria-expanded')).toBe('false');
    expect(main.inert).toBe(false);
  });

  it('makes the skip link inert with the page while open', async () => {
    window.location.hash = '#/w/ws_1/findings';
    render(<App />);
    const skip = screen.getByRole('link', { name: 'Skip to the page' }) as HTMLElement & { inert?: boolean };
    await act(async () => screen.getByRole('button', { name: 'Menu' }).click());
    expect(skip.inert).toBe(true);
    await act(async () => screen.getByRole('button', { name: 'Close menu' }).click());
    expect(skip.inert).toBe(false);
  });

  it('"Waiting on you" from the drawer ends with focus on the banner', async () => {
    pending = [{ id: 'rq_1', workspaceId: 'ws_1', agentRunId: 'a', kind: 'approval', site: 'x.com', details: 'Approve?', status: 'pending', createdAt: '' }];
    Element.prototype.scrollIntoView = vi.fn();
    window.location.hash = '#/w/ws_1/findings';
    render(<App />);
    const banner = (await screen.findByRole('heading', { name: 'Waiting on you (1)' })).closest('section');
    await act(async () => screen.getByRole('button', { name: 'Menu' }).click());
    await act(async () => (screen.getByRole('button', { name: 'Waiting on you: 1' }) as HTMLButtonElement).click());
    expect(document.activeElement).toBe(banner);
  });

  it('the browser going Back with the drawer open closes it and leaves focus on the page', async () => {
    window.location.hash = '#/w/ws_1/findings';
    render(<App />);
    await act(async () => screen.getByRole('button', { name: 'Menu' }).click());
    await goTo('#/w/ws_1/competitors');
    expect(screen.getByRole('button', { name: 'Menu' }).getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement?.id).toBe('main');
  });

  it('a rail link chosen in the drawer leaves focus on the page', async () => {
    window.location.hash = '#/w/ws_1/findings';
    render(<App />);
    await act(async () => screen.getByRole('button', { name: 'Menu' }).click());
    await act(async () => within(screen.getByRole('navigation', { name: 'Main' })).getByRole('link', { name: 'Competitors' }).click());
    expect(document.activeElement?.id).toBe('main');
  });
});

describe('the scope description', () => {
  it('opens fully from a button, not only on hover', async () => {
    const long = 'A long description of what this part of the business is for. '.repeat(4);
    workspaces = [{ id: 'ws_1', name: 'Acme', sector: 'saas', createdAt: '', scope: { level: 'company', name: 'Acme', description: long } }];
    window.location.hash = '#/w/ws_1/findings';
    render(<App />);
    const rail = screen.getByRole('navigation', { name: 'Main' });
    const text = await within(rail).findByText(long.trim());
    expect(text.className).toBe('clamped');
    await act(async () => within(rail).getByRole('button', { name: 'Read all' }).click());
    expect(text.className).toBe('');
    expect(within(rail).getByRole('button', { name: 'Show less' }).getAttribute('aria-expanded')).toBe('true');
  });
});

describe('Back to a finding link', () => {
  it('lands the link again after the owner left it and filtered it away', async () => {
    findings = [finding('f1'), finding('f2', 'unverified')];
    Element.prototype.scrollIntoView = vi.fn();
    window.location.hash = '#/w/ws_1/findings/f1';
    render(<App />);
    await screen.findByText('claim f1');
    await goTo('#/w/ws_1/findings');
    await act(async () => screen.getByRole('button', { name: 'Not verified (1)' }).click());
    expect(screen.queryByText('claim f1')).toBeNull();
    await goTo('#/w/ws_1/findings/f1');
    expect((await screen.findByText('claim f1')).closest('.card')!.className).toContain('focus');
  });
});

describe('the run status re-reads the runs', () => {
  it('notices a phase that started with no event, after the last run seen was done', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      runs = [{ id: 'run_1', workspaceId: 'ws_1', phase: 'synthesis', status: 'done', startedAt: '2026-12-01T00:00:00Z', endedAt: '2026-12-01T01:00:00Z' }];
      window.location.hash = '#/w/ws_1/findings';
      render(<App />);
      expect(await screen.findByText('last run done')).toBeTruthy();
      runs = [...runs, { id: 'run_2', workspaceId: 'ws_1', phase: 'scoring', status: 'running', startedAt: '2026-12-02T00:00:00Z' }];
      await act(async () => vi.advanceTimersByTimeAsync(16_000));
      expect(await screen.findByText('research running')).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });
});
