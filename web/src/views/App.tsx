import { workspaceLabel } from '../logic/format.js';
import { useWorkspace } from '../logic/hooks.js';
import { href, useHashRoute, WORKSPACE_PAGES, workspaceHref, type WorkspacePage } from '../logic/router.js';
import { BusinessMap } from './BusinessMap.js';
import { Competitors } from './Competitors.js';
import { DecisionLog } from './DecisionLog.js';
import { Findings } from './Findings.js';
import { Flows } from './Flows.js'; // flow records and flow ranking
import { Interview } from './Interview.js';
import { Knowledge } from './Knowledge.js'; // knowledge store KS-7
import { Lessons } from './Lessons.js'; // learning loop WP-E
import { Experiments } from './Experiments.js'; // learning loop WP-F
import { Metrics } from './Metrics.js'; // learning loop WP-G
import { PendingRequests } from './PendingRequests.js';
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

export function App() {
  const route = useHashRoute();
  return (
    <div className="app">
      <header>
        <a className="brand" href={href({ name: 'workspaces' })}>
          Business Intelligence Factory
        </a>
        <nav>
          <a href={href({ name: 'workspaces' })} className={route.name === 'workspaces' ? 'current' : ''}>
            Workspaces
          </a>
          <a href={href({ name: 'settings' })} className={route.name === 'settings' ? 'current' : ''}>
            Settings
          </a>
          <a href={href({ name: 'feedback' })} className={route.name === 'feedback' ? 'current' : ''}>
            Send feedback
          </a>
        </nav>
      </header>
      <main>
        {route.name === 'workspaces' && <Workspaces />}
        {route.name === 'settings' && <Settings />}
        {route.name === 'feedback' && <SendFeedback />}
        {route.name === 'workspace' && <WorkspaceShell key={route.wsId} wsId={route.wsId} page={route.page} {...(route.path ? { path: route.path } : {})} />}
      </main>
    </div>
  );
}

function WorkspaceShell({ wsId, page, path }: { wsId: string; page: WorkspacePage; path?: string[] }) {
  const { workspace, parent } = useWorkspace(wsId);
  return (
    <div>
      <div className="ws-head">
        {parent && (
          <a className="muted" href={workspaceHref(parent.id)}>
            {parent.name} ›{' '}
          </a>
        )}
        <b>{workspace ? workspaceLabel(workspace) : wsId}</b>
        {workspace?.scope?.description && <div className="muted small">{workspace.scope.description}</div>}
      </div>
      <nav className="tabs">
        {WORKSPACE_PAGES.map((p) => (
          <a key={p.page} href={workspaceHref(wsId, p.page)} className={p.page === page ? 'current' : ''}>
            {p.label}
          </a>
        ))}
      </nav>
      {page !== 'research' && <PendingRequests wsId={wsId} />}
      <Page wsId={wsId} page={page} {...(path ? { path } : {})} />
    </div>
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
      return <Findings wsId={wsId} />;
    case 'competitors':
      return <Competitors wsId={wsId} />;
    case 'flows': // flow records and flow ranking
      return <Flows wsId={wsId} />;
    case 'strategy':
      return <Strategy wsId={wsId} />;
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
