/**
 * Where research stands, for every page head. Kept out of hooks.ts: it reads the document's visibility, and
 * hooks.ts is also type-checked without the DOM library (for the tests of its pure helpers).
 */
import { useEffect } from 'react';
import { api } from './api.js';
import { useBusEvents, useResource } from './hooks.js';

/**
 * The research state a page head shows: the run in progress, or else the last run that started. Reloaded when a
 * task or an agent run changes state.
 */
export function useRunStatus(wsId: string | null | undefined) {
  const res = useResource(`run-status:${wsId ?? ''}`, wsId ? () => api.listRuns(wsId) : null);
  useBusEvents(wsId, (e) => {
    if (e.type === 'task_status' || e.type === 'run_status') void res.reload();
  });
  const runs = res.data ?? [];
  const running = runs.find((r) => r.status === 'running');
  const last = [...runs].sort((a, b) => b.startedAt.localeCompare(a.startedAt))[0];
  // A phase can start and end without a task or agent run event (scoring), so the runs are re-read on a timer
  // while the tab is in view, whatever the last state seen, and at once when the tab comes back into view.
  const { reload } = res;
  useEffect(() => {
    const tick = () => document.visibilityState === 'visible' && void reload();
    document.addEventListener('visibilitychange', tick);
    const timer = setInterval(tick, RUN_STATUS_POLL_MS);
    return () => {
      document.removeEventListener('visibilitychange', tick);
      clearInterval(timer);
    };
  }, [reload]);
  return { run: running ?? last ?? null, running: !!running, loaded: res.data !== undefined };
}

/** How often a page head re-reads the runs (one small list) while the tab is in view. */
const RUN_STATUS_POLL_MS = 15_000;
