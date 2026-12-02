import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { shortDate, workspaceLabel } from '../logic/format.js';
import { useRequests, useWorkspace } from '../logic/hooks.js';
import { useRunStatus } from '../logic/runStatus.js';
import { onViewportChange } from '../logic/theme.js';
import { href, PAGE_GROUPS, pageInfo, useHashRoute, WORKSPACE_PAGES, workspaceHref, type Route, type WorkspacePage } from '../logic/router.js';
import { BusinessMap } from './BusinessMap.js';
import { Competitors } from './Competitors.js';
import { DecisionLog } from './DecisionLog.js';
import { Findings } from './Findings.js';
import { Flows } from './Flows.js'; // flow records and flow ranking
import { Interview } from './Interview.js';
import { Knowledge } from './Knowledge.js'; // knowledge store KS-7
import { ClampedText } from './ClampedText.js';
import { Legend } from './Legend.js';
import { Lessons } from './Lessons.js'; // learning loop WP-E
import { Experiments } from './Experiments.js'; // learning loop WP-F
import { Metrics } from './Metrics.js'; // learning loop WP-G
import { PendingRequests, WAITING_ID } from './PendingRequests.js';
import { Personas } from './Personas.js';
import { Research } from './Research.js';
import { ReviewQueue } from './ReviewQueue.js';
import { Schedule } from './Schedule.js';
import { SendFeedback } from './SendFeedback.js'; // feedback bundle
import { Settings } from './Settings.js';
import { Stakeholders } from './Stakeholders.js'; // stakeholder personas
import { You } from './You.js'; // user persona
import { Strategy } from './Strategy.js';
import { Usage } from './Usage.js';
import { Workspaces } from './Workspaces.js';

/**
 * The shell (docs/ui/information-architecture.md): a rail with the workspace and its pages in five groups,
 * and the page. On a narrow screen the rail is a drawer behind the menu button of the top bar.
 */
export function App() {
  const route = useHashRoute();
  const menu = useDrawer(href(route));
  const wsId = route.name === 'workspace' ? route.wsId : null;
  return (
    <div className={`app${menu.open ? ' menu-open' : ''}`}>
      {/* Not a plain anchor: the hash is the router's, so "#main" would be read as a route. */}
      <a className="skip-link" href="#main" ref={menu.backgroundRef(2)} onClick={(e) => { e.preventDefault(); document.getElementById('main')?.focus(); }}>
        Skip to the page
      </a>
      <header className="topbar" ref={menu.backgroundRef(0)}>
        <button type="button" className="menu-button" ref={menu.buttonRef} aria-expanded={menu.open} aria-controls="rail" onClick={menu.toggle}>
          <span className="menu-icon" aria-hidden="true" />
          Menu
        </button>
        <a className="brand" href={href({ name: 'workspaces' })}>
          <span className="brand-mark" aria-hidden="true">
            BF
          </span>
          Business Intelligence Factory
        </a>
      </header>
      {/* A click on any link in the rail closes the drawer, even a link to the page already open. */}
      <nav id="rail" className="rail" aria-label="Main" ref={menu.railRef} onClick={(e) => (e.target as Element).closest('a') && menu.close('page')}>
        <button type="button" className="rail-close" onClick={() => menu.close('menu')}>
          Close menu
        </button>
        <a className="brand" href={href({ name: 'workspaces' })}>
          <span className="brand-mark" aria-hidden="true">
            BF
          </span>
          Business Intelligence Factory
        </a>
        {wsId && route.name === 'workspace' ? (
          <WorkspaceNav wsId={wsId} page={route.page} onWaiting={() => (menu.open ? menu.close('waiting') : showWaiting())} />
        ) : (
          <GlobalNav route={route} />
        )}
        <div className="rail-foot">
          <a href={href({ name: 'settings' })} aria-current={route.name === 'settings' ? 'page' : undefined}>
            Settings
          </a>
          <a href={href({ name: 'feedback' })} aria-current={route.name === 'feedback' ? 'page' : undefined}>
            Send feedback
          </a>
          <Legend />
        </div>
      </nav>
      <button type="button" className="scrim" aria-hidden="true" tabIndex={-1} onClick={() => menu.close('menu')} />
      <main id="main" tabIndex={-1} ref={menu.backgroundRef(1)}>
        {route.name === 'workspaces' && <Workspaces />}
        {route.name === 'settings' && <Settings />}
        {route.name === 'feedback' && <SendFeedback />}
        {route.name === 'workspace' && <WorkspacePage key={route.wsId} wsId={route.wsId} page={route.page} {...(route.path ? { path: route.path } : {})} />}
      </main>
    </div>
  );
}

/** Where focus goes once the drawer has closed and the page behind it is no longer inert. */
type AfterClose = 'menu' | 'page' | 'waiting' | null;

/**
 * The narrow-screen drawer: opening moves focus into it and makes everything behind it inert (the skip link,
 * the top bar, the page). Escape, Close or the shade shut it and give focus back to Menu. Following a link in
 * it shuts it and puts focus on the page. "Waiting on you" shuts it and then moves focus to the banner. It never
 * stays open once the layout is wide.
 */
function useDrawer(address: string) {
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const railRef = useRef<HTMLElement>(null);
  const background = useRef<Array<HTMLElement | null>>([]);
  const after = useRef<AfterClose>(null);
  const openRef = useRef(false);
  openRef.current = open;
  const close = useCallback((then: AfterClose) => {
    // Only a drawer that was open hands focus on: a rail link on a wide screen leaves focus to the browser.
    after.current = openRef.current ? then : null;
    setOpen(false);
  }, []);
  // Any navigation shuts the drawer, the browser's Back included, and focus goes to the page it opened.
  useEffect(() => close('page'), [address, close]);
  useEffect(() => onViewportChange((narrow) => !narrow && close(null)), [close]);
  useEffect(() => {
    for (const el of background.current) if (el) el.inert = open;
    if (!open) {
      // Focus moves only now: an inert element cannot take it.
      const then = after.current;
      after.current = null;
      if (then === 'menu') buttonRef.current?.focus();
      else if (then === 'page') document.getElementById('main')?.focus();
      else if (then === 'waiting') showWaiting();
      return;
    }
    railRef.current?.querySelector<HTMLElement>('.rail-close')?.focus();
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close('menu');
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, close]);
  return {
    open,
    toggle: () => setOpen((v) => !v),
    close,
    buttonRef,
    railRef,
    /** The skip link, the top bar and the page, made inert while the drawer is open. */
    backgroundRef: (i: number) => (el: HTMLElement | null) => {
      background.current[i] = el;
    },
  };
}

function GlobalNav({ route }: { route: Route }) {
  return (
    <div className="nav-group">
      <a href={href({ name: 'workspaces' })} aria-current={route.name === 'workspaces' ? 'page' : undefined}>
        Workspaces
      </a>
    </div>
  );
}

/** The workspace, its parent, and its pages by group. The "Waiting on you" count rides on the group that answers it. */
function WorkspaceNav({ wsId, page, onWaiting }: { wsId: string; page: WorkspacePage; onWaiting: () => void }) {
  const { workspace, parent } = useWorkspace(wsId);
  const { pending } = useRequests(wsId);
  return (
    <>
      <div className="rail-workspace">
        <a className="small" href={href({ name: 'workspaces' })}>
          All workspaces
        </a>
        {parent && (
          <a className="small" href={workspaceHref(parent.id, page)}>
            {parent.name}
          </a>
        )}
        <div className="rail-workspace-name">{workspace ? workspaceLabel(workspace) : wsId}</div>
        {workspace?.scope?.description && <ClampedText className="rail-scope" text={workspace.scope.description} clampAt={SCOPE_CLAMP} />}
        {pending.length > 0 && (
          // A button, not an anchor: the hash is the router's.
          <button type="button" className="rail-waiting" onClick={onWaiting}>
            {`Waiting on you: ${pending.length}`}
          </button>
        )}
      </div>
      {PAGE_GROUPS.map((g) => (
        <div key={g.group} className="nav-group" role="group" aria-labelledby={`nav-${g.group}`}>
          <div className="nav-group-label" id={`nav-${g.group}`}>
            {g.label}
          </div>
          {WORKSPACE_PAGES.filter((p) => p.group === g.group).map((p) => (
            <a key={p.page} href={workspaceHref(wsId, p.page)} aria-current={p.page === page ? 'page' : undefined}>
              {p.label}
            </a>
          ))}
        </div>
      ))}
    </>
  );
}

/** Characters of a scope description shown before "Read all" (about four lines of the rail). */
const SCOPE_CLAMP = 140;

/** The "Waiting on you" banner of the page: scrolled to and given focus. */
function showWaiting() {
  const banner = document.getElementById(WAITING_ID);
  banner?.scrollIntoView?.({ block: 'start' });
  banner?.focus();
}

function WorkspacePage({ wsId, page, path }: { wsId: string; page: WorkspacePage; path?: string[] }) {
  const info = pageInfo(page);
  return (
    <div className={`page page-${page}`}>
      {page !== 'research' && <PendingRequests wsId={wsId} />}
      <PageHead title={info.label} blurb={info.blurb}>
        <RunStatus wsId={wsId} />
      </PageHead>
      <Page wsId={wsId} page={page} {...(path ? { path } : {})} />
    </div>
  );
}

function PageHead({ title, blurb, children }: { title: string; blurb: string; children?: ReactNode }) {
  return (
    <header className="page-head">
      <div className="page-title">
        <h1>{title}</h1>
        {children}
      </div>
      <p>{blurb}</p>
    </header>
  );
}

/** Where research stands, in every page head: the phase running now, or the last run and how it ended. */
function RunStatus({ wsId }: { wsId: string }) {
  const { run, running, loaded } = useRunStatus(wsId);
  if (!loaded) return null;
  if (!run) return <span className="run-status muted">No research run yet</span>;
  const when = shortDate(running ? run.startedAt : (run.endedAt ?? run.startedAt));
  return (
    <a className="run-status" href={workspaceHref(wsId, 'research', run.id)}>
      <span className={`status ${running ? 'running' : run.status}`}>{running ? 'research running' : `last run ${run.status}`}</span>
      <span>{`${run.phase.replace(/_/g, ' ')}, ${running ? `since ${when}` : when}`}</span>
    </a>
  );
}

function Page({ wsId, page, path }: { wsId: string; page: WorkspacePage; path?: string[] }) {
  switch (page) {
    case 'map':
      return <BusinessMap wsId={wsId} />;
    case 'interview':
      return <Interview wsId={wsId} />;
    case 'personas':
      return <Personas wsId={wsId} />;
    case 'stakeholders': // stakeholder personas
      return <Stakeholders wsId={wsId} />;
    case 'research':
      return <Research wsId={wsId} {...(path ? { path } : {})} />;
    case 'findings':
      return <Findings wsId={wsId} {...(path?.[0] ? { focus: path[0] } : {})} />;
    case 'competitors':
      return <Competitors wsId={wsId} />;
    case 'flows': // flow records and flow ranking
      return <Flows wsId={wsId} />;
    case 'strategy':
      return <Strategy wsId={wsId} {...(path?.[0] ? { selected: path[0] } : {})} />;
    case 'review':
      return <ReviewQueue wsId={wsId} />;
    case 'decisions':
      return <DecisionLog wsId={wsId} />;
    case 'schedule':
      return <Schedule wsId={wsId} />;
    case 'usage':
      return <Usage wsId={wsId} />;
    case 'knowledge': // knowledge store KS-7
      return <Knowledge wsId={wsId} />;
    case 'lessons': // learning loop WP-E
      return <Lessons wsId={wsId} />;
    case 'experiments': // learning loop WP-F
      return <Experiments wsId={wsId} />;
    case 'metrics': // learning loop WP-G
      return <Metrics wsId={wsId} />;
    case 'you': // user persona
      return <You wsId={wsId} />;
  }
}
