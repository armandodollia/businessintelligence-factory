// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { actionLabel, badgeOf, chainInWords, itemName, replacedItem, resolvedText, RETRY_AFTER_MS, stillHoldsLabel, type FlagView } from '../../web/src/logic/evidenceFlags.js';
import { EvidenceChangedSection } from '../../web/src/views/EvidenceChanged.js';
import { Strategy } from '../../web/src/views/Strategy.js';
import { Competitors } from '../../web/src/views/Competitors.js';
import { Hypotheses } from '../../web/src/views/Hypotheses.js';
import { Personas } from '../../web/src/views/Personas.js';
import { Research } from '../../web/src/views/Research.js';
import { href, parseRoute } from '../../web/src/logic/router.js';

type Reply = { status?: number; body: unknown };
let routes: Record<string, (body: unknown) => Reply>;
let calls: Array<{ method: string; path: string; body: unknown }>;

beforeEach(() => {
  routes = {};
  calls = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input), 'http://localhost');
      const method = (init?.method ?? 'GET').toUpperCase();
      const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined;
      calls.push({ method, path: url.pathname, body });
      const r = routes[`${method} ${url.pathname}`]?.(body) ?? { status: 200, body: [] };
      return new Response(JSON.stringify(r.body), { status: r.status ?? 200, headers: { 'content-type': 'application/json' } });
    }),
  );
  vi.stubGlobal('EventSource', class { addEventListener() {} removeEventListener() {} close() {} });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const BASE = '/api/workspaces/ws_1/evidence-flags';
const AT = '2026-11-24T09:00:00.000Z';

function flag(over: Partial<FlagView> = {}): FlagView {
  return {
    id: 'evf_1', workspaceId: 'ws_1', itemType: 'recommendation', itemId: 'rec_1', citedId: 'fnd_3', cause: 'fact_screenshot_changed', action: 'recheck_fact',
    status: 'open', uploadDerived: false, createdAt: AT,
    chain: [
      { kind: 'artifact', id: 'art_1', change: 'new_capture', ref: 'art_9', at: AT, by: 'sch_weekly', byLabel: 'Weekly competitors', label: 'The pricing screenshot' },
      { kind: 'finding', id: 'fnd_3', change: 'cites', label: 'Acme Pro: Acme Pro costs $10 a month' },
      { kind: 'recommendation', id: 'rec_1', change: 'cites', label: 'Lower the Pro price' },
    ],
    ...over,
  };
}

/** An EventSource stand-in whose instances the test fires bus events into. */
function liveBus(): Array<{ url: string; fire: (data: unknown) => void }> {
  const sources: Array<{ url: string; fire: (data: unknown) => void }> = [];
  vi.stubGlobal(
    'EventSource',
    class {
      private readonly fns: Array<(e: { data: string }) => void> = [];
      constructor(url: string) {
        sources.push({ url, fire: (data) => this.fns.forEach((fn) => fn({ data: JSON.stringify(data) })) });
      }
      addEventListener(type: string, fn: (e: { data: string }) => void) {
        if (type === 'message') this.fns.push(fn);
      }
      removeEventListener() {}
      close() {}
    },
  );
  return sources;
}

describe('the chain in words and the button', () => {
  it('says what changed, link by link, from the change to the item', () => {
    const lines = chainInWords(flag());
    expect(lines[0]).toMatch(/^The screenshot "The pricing screenshot" was captured again on .+ \(Weekly competitors\) and looks different\.$/);
    expect(lines.slice(1)).toEqual(['Fact "Acme Pro: Acme Pro costs $10 a month" cites that screenshot.', 'This recommendation cites that fact.']);
    const replaced = flag({ cause: 'fact_replaced', chain: [{ kind: 'finding', id: 'fnd_3', change: 'replaced_by', ref: 'fnd_7', refLabel: 'Acme Pro costs $12', label: 'Acme Pro costs $10' }, { kind: 'persona', id: 'per_1', change: 'cites', label: 'SMB' }] });
    expect(chainInWords(replaced)).toEqual(['Fact "Acme Pro costs $10" was replaced by "Acme Pro costs $12".', 'This persona cites that fact.']);
    const withheld = flag({ chain: [{ kind: 'artifact', id: 'art_1', change: 'new_capture', label: 'withheld', withheld: true }, { kind: 'competitor', id: 'cmp_1', change: 'cites', label: 'Rival' }] });
    expect(chainInWords(withheld)[0]).toBe('The screenshot from private research (withheld) was captured again and looks different.');
  });

  it('names the action of each cause, and the badge says what is going on', () => {
    expect([actionLabel('resynthesize'), actionLabel('recheck_fact'), actionLabel('rewalk')]).toEqual(['Re-synthesize', 'Re-check the fact', 'Walk again']);
    expect(badgeOf([flag()])).toEqual({ queued: [], open: true });
    const queued = flag({ status: 'queued', action: 'resynthesize', taskId: 'tsk_1' });
    expect(badgeOf([queued])).toEqual({ queued: [{ text: 'Re-synthesizing', flag: queued }], open: false });
    // An action in progress on one flag and another flag still open: both.
    expect(badgeOf([queued, flag({ id: 'evf_2' })])).toEqual({ queued: [{ text: 'Re-synthesizing', flag: queued }], open: true });
    expect(badgeOf([flag({ status: 'dismissed' })])).toBeNull();
    // Council round 13, ui/F18: every action in progress, one per task (two flags one task queued show it once).
    const recheck = flag({ id: 'evf_3', status: 'queued', action: 'recheck_fact', taskId: 'tsk_2' });
    const sameTask = flag({ id: 'evf_4', citedId: 'fnd_5', status: 'queued', action: 'resynthesize', taskId: 'tsk_1' });
    expect(badgeOf([queued, recheck, sameTask])).toEqual({
      queued: [{ text: 'Re-synthesizing', flag: queued }, { text: 'Re-checking the fact', flag: recheck }],
      open: false,
    });
  });
});

describe('the badge on Strategy', () => {
  const recs = [{ id: 'rec_1', workspaceId: 'ws_1', title: 'Lower the Pro price', summary: 's', criteria: {}, findingIds: [], personaFeedback: [], priority: 1, createdAt: AT, status: 'verified' }];

  it('opens the panel with the chain, the action of the cause and "Still holds"; "Still holds" sends the reason', async () => {
    routes[`GET /api/workspaces/ws_1/recommendations`] = () => ({ body: recs });
    routes[`GET ${BASE}`] = () => ({ body: { flags: [flag()] } });
    routes[`POST ${BASE}/evf_1/dismiss`] = () => ({ body: { flag: flag({ status: 'dismissed' }) } });
    await act(async () => void render(<Strategy wsId="ws_1" />));
    const badge = await screen.findByRole('button', { name: 'Evidence changed' });
    await act(async () => void fireEvent.click(badge));
    expect(screen.getByText('This recommendation cites that fact.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Re-check the fact' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Re-synthesize' })).toBeNull();
    fireEvent.change(screen.getByLabelText('reason'), { target: { value: 'still cheaper' } });
    routes[`GET ${BASE}`] = () => ({ body: { flags: [flag({ status: 'dismissed', resolution: 'held' })] } });
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Still holds' })));
    expect(calls.find((c) => c.method === 'POST')).toEqual({ method: 'POST', path: `${BASE}/evf_1/dismiss`, body: { reason: 'still cheaper' } });
    expect(screen.queryByRole('button', { name: 'Evidence changed' })).toBeNull();
  });

  it('round 10, ui/F16: the panel opens next to the badge, never inside an inline element', async () => {
    routes[`GET /api/workspaces/ws_1/recommendations`] = () => ({ body: recs });
    routes[`GET ${BASE}`] = () => ({ body: { flags: [flag()] } });
    const { container } = await act(async () => render(<Strategy wsId="ws_1" />));
    await act(async () => void fireEvent.click(await screen.findByRole('button', { name: 'Evidence changed' })));
    const panel = container.querySelector('.evidence-panel')!;
    expect(panel).toBeTruthy();
    expect(panel.closest('span, b, a, button, label, p')).toBeNull();
  });

  it('round 11, ui/F17: the panel\'s buttons wrap, so a long "Still holds" label never squeezes the 320px Strategy cell', async () => {
    routes[`GET /api/workspaces/ws_1/recommendations`] = () => ({ body: recs });
    routes[`GET ${BASE}`] = () => ({ body: { flags: [flag()] } });
    await act(async () => void render(<Strategy wsId="ws_1" />));
    await act(async () => void fireEvent.click(await screen.findByRole('button', { name: 'Evidence changed' })));
    const row = screen.getByRole('button', { name: 'Still holds' }).parentElement!;
    expect(row.classList.contains('row')).toBe(true);
    expect(row.classList.contains('wrap')).toBe(true);
  });

  it('a queued action shows "Re-synthesizing" with a link to that task; no flag shows nothing', async () => {
    routes[`GET /api/workspaces/ws_1/recommendations`] = () => ({ body: recs });
    routes[`GET ${BASE}`] = () => ({
      body: { flags: [flag({ status: 'queued', action: 'resynthesize', taskId: 'tsk_9', task: { id: 'tsk_9', status: 'running', saved: [], runId: 'rrun_9' } })] },
    });
    await act(async () => void render(<Strategy wsId="ws_1" />));
    expect(await screen.findByText('Re-synthesizing')).toBeTruthy();
    expect(screen.getByText('task tsk_9').getAttribute('href')).toBe('#/w/ws_1/research/rrun_9/tsk_9');
    cleanup();
    routes[`GET ${BASE}`] = () => ({ status: 500, body: { error: 'boom' } });
    await act(async () => void render(<Strategy wsId="ws_1" />));
    expect(screen.queryByText(/Evidence changed|boom/)).toBeNull();
  });
});

describe('an item with an action in progress and another flag open', () => {
  const recs = [{ id: 'rec_1', workspaceId: 'ws_1', title: 'Lower the Pro price', summary: 's', criteria: {}, findingIds: [], personaFeedback: [], priority: 1, createdAt: AT, status: 'verified' }];

  it('shows the action in progress with its task and still opens the panel of the open flag', async () => {
    routes[`GET /api/workspaces/ws_1/recommendations`] = () => ({ body: recs });
    routes[`GET ${BASE}`] = () => ({
      body: {
        flags: [
          flag({ id: 'evf_1', status: 'queued', taskId: 'tsk_9', task: { id: 'tsk_9', status: 'running', saved: [], runId: 'rrun_9' } }),
          flag({ id: 'evf_2', citedId: 'fnd_4', action: 'resynthesize', cause: 'fact_replaced' }),
        ],
      },
    });
    await act(async () => void render(<Strategy wsId="ws_1" />));
    expect(await screen.findByText('Re-checking the fact')).toBeTruthy();
    expect(screen.getByText('task tsk_9').getAttribute('href')).toBe('#/w/ws_1/research/rrun_9/tsk_9');
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Evidence changed' })));
    expect(screen.getByRole('button', { name: 'Re-synthesize' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Still holds' })).toBeTruthy();
  });
});

/**
 * Council round 13, ui/F18 and the ui follow-up: the badge on every page that shows one renders every action in
 * progress (one per task) next to the "Evidence changed" button of the item's open flag.
 */
describe('round 13: the badge on Personas, Competitors and Hypotheses shows every action in progress', () => {
  const chainOf = (kind: 'persona' | 'competitor' | 'hypothesis', id: string): FlagView['chain'] => [
    { kind: 'finding', id: 'fnd_3', change: 'replaced_by', ref: 'fnd_7', label: 'Acme Pro costs $10' },
    { kind, id, change: 'cites', label: 'the item' },
  ];
  /** Two actions in progress on the item (its own re-synthesis, a re-check of a parent fact) and one flag open. */
  const flagsOn = (itemType: 'persona' | 'competitor' | 'hypothesis', itemId: string) => [
    flag({ id: 'evf_1', itemType, itemId, status: 'queued', action: 'resynthesize', taskId: 'tsk_1', task: { id: 'tsk_1', status: 'running', saved: [], runId: 'rrun_1' }, chain: chainOf(itemType, itemId) }),
    flag({ id: 'evf_2', itemType, itemId, citedId: 'fnd_8', status: 'queued', action: 'recheck_fact', taskId: 'tsk_2', task: { id: 'tsk_2', status: 'running', saved: [], runId: 'rrun_2' }, chain: chainOf(itemType, itemId) }),
    flag({ id: 'evf_3', itemType, itemId, citedId: 'fnd_9', status: 'open', action: 'resynthesize', cause: 'fact_replaced', chain: chainOf(itemType, itemId) }),
  ];
  async function badgeIn(card: HTMLElement) {
    expect(await within(card).findByText('Re-synthesizing')).toBeTruthy();
    expect(within(card).getByText('Re-checking the fact')).toBeTruthy();
    expect(within(card).getByText('task tsk_1').getAttribute('href')).toBe('#/w/ws_1/research/rrun_1/tsk_1');
    expect(within(card).getByText('task tsk_2').getAttribute('href')).toBe('#/w/ws_1/research/rrun_2/tsk_2');
    await act(async () => void fireEvent.click(within(card).getByRole('button', { name: 'Evidence changed' })));
    expect(within(card).getByRole('button', { name: 'Re-synthesize' })).toBeTruthy();
  }

  it('Personas', async () => {
    routes['GET /api/workspaces/ws_1/personas'] = () => ({
      body: [{ id: 'per_1', workspaceId: 'ws_1', slug: 'smb', segment: 'SMB owner', agentMdPath: 'personas/smb.md', version: 1, profile: {}, status: 'verified' }],
    });
    routes[`GET ${BASE}`] = () => ({ body: { flags: flagsOn('persona', 'per_1') } });
    await act(async () => void render(<Personas wsId="ws_1" />));
    await badgeIn((await screen.findByText('SMB owner')).closest('.card') as HTMLElement);
  });

  it('Competitors', async () => {
    routes['GET /api/workspaces/ws_1/competitors'] = () => ({
      body: [{
        id: 'cmp_1', workspaceId: 'ws_1', name: 'Rival Co', threat: 3, directness: 3, comparison: { pricing: 3, onboarding: 3, ux: 3, features: 3 }, criteria: {},
        evidence: [], createdAt: AT, updatedAt: AT, status: 'verified',
      }],
    });
    routes[`GET ${BASE}`] = () => ({ body: { flags: flagsOn('competitor', 'cmp_1') } });
    await act(async () => void render(<Competitors wsId="ws_1" />));
    await badgeIn((await screen.findByText('Rival Co')).closest('.card') as HTMLElement);
  });

  it('Hypotheses', async () => {
    routes['GET /api/workspaces/ws_1/hypotheses'] = () => ({
      body: [{ id: 'hyp_1', workspaceId: 'ws_1', symptomId: 'sym_1', hypothesis: 'Price rise drives churn', confidence: 60, evidence: [], createdAt: AT, status: 'verified' }],
    });
    routes['GET /api/workspaces/ws_1/symptoms'] = () => ({ body: [{ id: 'sym_1', workspaceId: 'ws_1', kind: 'symptom', title: 'Churn up', detail: '', criteria: {}, evidence: [] }] });
    routes[`GET ${BASE}`] = () => ({ body: { flags: flagsOn('hypothesis', 'hyp_1') } });
    await act(async () => void render(<Hypotheses wsId="ws_1" />));
    await badgeIn((await screen.findByText(/Price rise drives churn/, { selector: 'p' })).closest('.card') as HTMLElement);
  });
});

describe('a flag open again after its action', () => {
  const recs = [{ id: 'rec_1', workspaceId: 'ws_1', title: 'Lower the Pro price', summary: 's', criteria: {}, findingIds: [], personaFeedback: [], priority: 1, createdAt: AT, status: 'verified' }];
  const reopened = (status: string) =>
    flag({ action: 'resynthesize', cause: 'fact_replaced', status: 'open', taskId: 'tsk_9', task: { id: 'tsk_9', status, saved: [], runId: 'rrun_9' } });

  it.each([
    ['unverified', 'The last re-synthesis ended unverified.'],
    ['failed', 'The last re-synthesis failed.'],
    ['verified', 'The last re-synthesis ended without redoing the item.'],
    ['queued', 'The last re-synthesis was stopped.'],
  ])('says how the last attempt ended (task %s) and links to its task', async (status, text) => {
    routes[`GET /api/workspaces/ws_1/recommendations`] = () => ({ body: recs });
    routes[`GET ${BASE}`] = () => ({ body: { flags: [reopened(status)] } });
    await act(async () => void render(<Strategy wsId="ws_1" />));
    await act(async () => void fireEvent.click(await screen.findByRole('button', { name: 'Evidence changed' })));
    expect(screen.getByText(text)).toBeTruthy();
    expect(screen.getByText('task tsk_9').getAttribute('href')).toBe('#/w/ws_1/research/rrun_9/tsk_9');
    expect(screen.getByRole('button', { name: 'Re-synthesize' })).toBeTruthy();
  });

  it('a flag never acted on says nothing about an attempt', async () => {
    routes[`GET /api/workspaces/ws_1/recommendations`] = () => ({ body: recs });
    routes[`GET ${BASE}`] = () => ({ body: { flags: [flag()] } });
    await act(async () => void render(<Strategy wsId="ws_1" />));
    await act(async () => void fireEvent.click(await screen.findByRole('button', { name: 'Evidence changed' })));
    expect(screen.queryByText(/The last /)).toBeNull();
    expect(screen.queryByText(/^task /)).toBeNull();
  });
});

describe('after a re-synthesis', () => {
  const rec = (id: string, title: string) => ({ id, workspaceId: 'ws_1', title, summary: 's', criteria: {}, findingIds: [], personaFeedback: [], priority: 1, createdAt: AT, status: 'verified' });
  /** A flag resolved `days` ago (a day by default: within the window the review queue shows). */
  const resolved = (saved: string[], days = 1) =>
    flag({
      cause: 'fact_replaced', action: 'resynthesize', status: 'resolved', resolution: 'revised', taskId: 'tsk_9', task: { id: 'tsk_9', status: 'verified', saved, runId: 'rrun_9' },
      updatedAt: new Date(Date.now() - days * 86_400_000).toISOString(),
    });

  it('the recommendation that replaced a superseded one says so and names the old one', async () => {
    routes[`GET /api/workspaces/ws_1/recommendations`] = () => ({ body: [rec('rec_2', 'Lower the Pro price to $8')] });
    routes[`GET ${BASE}`] = () => ({ body: { flags: [resolved(['rec_2'])] } });
    await act(async () => void render(<Strategy wsId="ws_1" />));
    expect(await screen.findByText('Re-synthesized from "Lower the Pro price"')).toBeTruthy();
  });

  it('a resolved flag links to the page that shows what replaced the item (the page reads no item id), once', async () => {
    routes[`GET /api/workspaces/ws_1/recommendations`] = () => ({ body: [rec('rec_1', 'Lower the Pro price')] });
    routes[`GET ${BASE}`] = () => ({ body: { flags: [resolved(['rec_2', 'rec_3'])] } });
    await act(async () => void render(<Strategy wsId="ws_1" />));
    expect(await screen.findByText('Re-synthesized: revised')).toBeTruthy();
    expect(screen.getAllByRole('link', { name: /what replaced it/ }).map((a) => a.getAttribute('href'))).toEqual(['#/w/ws_1/strategy']);
  });

  it('a flag resolved more than seven days ago shows no badge, on the old item or the new one (council round 6, ui/F11)', async () => {
    routes[`GET /api/workspaces/ws_1/recommendations`] = () => ({ body: [rec('rec_1', 'Lower the Pro price'), rec('rec_2', 'Lower the Pro price to $8')] });
    routes[`GET ${BASE}`] = () => ({ body: { flags: [resolved(['rec_2'], 9)] } });
    await act(async () => void render(<Strategy wsId="ws_1" />));
    expect(await screen.findByText('Lower the Pro price to $8')).toBeTruthy();
    expect(screen.queryByText('Re-synthesized: revised')).toBeNull();
    expect(screen.queryByRole('link', { name: /what replaced it/ })).toBeNull();
    expect(screen.queryByText(/Re-synthesized from/)).toBeNull();
  });
});

describe('a link to one task', () => {
  it('the route keeps the run and the task, and the Research page shows that run with the task marked', async () => {
    expect(parseRoute('#/w/ws_1/research/rrun_9/tsk_9')).toEqual({ name: 'workspace', wsId: 'ws_1', page: 'research', path: ['rrun_9', 'tsk_9'] });
    expect(href(parseRoute('#/w/ws_1/research/rrun_9/tsk_9'))).toBe('#/w/ws_1/research/rrun_9/tsk_9');
    expect(parseRoute('#/w/ws_1/research')).toEqual({ name: 'workspace', wsId: 'ws_1', page: 'research' });
    const task = (id: string, runId: string) => ({
      id, workspaceId: 'ws_1', runId, phase: 'synthesis', type: 'synthesize_recommendations', brief: `brief ${id}`, model: { provider: 'claude', model: 'opus' },
      needsBrowser: false, acceptanceCriteria: [], status: 'running', round: 1, createdAt: AT,
    });
    routes['GET /api/workspaces/ws_1/runs'] = () => ({
      body: [
        { id: 'rrun_10', workspaceId: 'ws_1', phase: 'deep_dives', status: 'done', startedAt: '2026-11-25T09:00:00.000Z' },
        { id: 'rrun_9', workspaceId: 'ws_1', phase: 'synthesis', status: 'running', startedAt: AT },
      ],
    });
    const asked: string[] = [];
    routes['GET /api/workspaces/ws_1/tasks'] = () => ({ body: [] });
    const fetchStub = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
    const inner = fetchStub.getMockImplementation()!;
    fetchStub.mockImplementation(async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input), 'http://localhost');
      if (url.pathname === '/api/workspaces/ws_1/tasks') {
        const runId = url.searchParams.get('runId') ?? '';
        asked.push(runId);
        return new Response(JSON.stringify(runId === 'rrun_9' ? [task('tsk_8', 'rrun_9'), task('tsk_9', 'rrun_9')] : []), { headers: { 'content-type': 'application/json' } });
      }
      return inner(input, init);
    });
    await act(async () => void render(<Research wsId="ws_1" path={['rrun_9', 'tsk_9']} />));
    await screen.findByText('brief tsk_9');
    expect(asked).toContain('rrun_9');
    expect(screen.getByText('brief tsk_9').closest('tr')!.className).toContain('focus');
    expect(screen.getByText('brief tsk_8').closest('tr')!.className).not.toContain('focus');
  });
});

describe('the review queue section', () => {
  it('lists each flagged item once with its buttons; a 409 says why the action cannot run', async () => {
    routes[`GET ${BASE}`] = () => ({
      body: {
        flags: [
          flag({ id: 'evf_2', itemType: 'flow', itemId: 'flw_1', cause: 'screenshot_changed', action: 'rewalk', chain: [{ kind: 'artifact', id: 'art_2', change: 'new_capture', label: 'Step 2' }, { kind: 'flow', id: 'flw_1', change: 'cites', label: 'Rival sign-up' }] }),
          flag(),
          flag({ id: 'evf_3', status: 'dismissed' }),
        ],
      },
    });
    routes[`POST ${BASE}/evf_2/resynthesize`] = () => ({ status: 409, body: { error: 'research is running for this part of the business; try again when it has finished' } });
    await act(async () => void render(<EvidenceChangedSection wsId="ws_1" />));
    expect(await screen.findByText('Evidence changed (2)')).toBeTruthy();
    const flowCard = screen.getByText('Rival sign-up').closest('.card') as HTMLElement;
    const walk = within(flowCard).getByRole('button', { name: 'Walk again' });
    await act(async () => void fireEvent.click(walk));
    expect(calls.filter((c) => c.method === 'POST').map((c) => c.path)).toEqual([`${BASE}/evf_2/resynthesize`]);
    expect(within(flowCard).getByText(/research is running/)).toBeTruthy();
    expect((within(flowCard).getByRole('button', { name: 'Walk again' }) as HTMLButtonElement).disabled).toBe(true);
    const recCard = screen.getByText('Lower the Pro price').closest('.card') as HTMLElement;
    expect(within(recCard).getByRole('button', { name: 'Re-check the fact' })).toBeTruthy();
  });

  it('shows the re-syntheses resolved in the last seven days, a withdrawn or kept one too, under the open items (council round 5, ui/F10)', async () => {
    const now = Date.now();
    const daysAgo = (n: number) => new Date(now - n * 86_400_000).toISOString();
    const hyp = (id: string, label: string) => [{ kind: 'finding' as const, id: 'fnd_3', change: 'replaced_by' as const, label: 'Acme Pro costs $10' }, { kind: 'hypothesis' as const, id, change: 'cites' as const, label }];
    routes[`GET ${BASE}`] = () => ({
      body: {
        flags: [
          flag({ id: 'evf_w', itemId: 'rec_w', status: 'resolved', resolution: 'withdrawn', updatedAt: daysAgo(1), chain: [{ kind: 'recommendation', id: 'rec_w', change: 'cites', label: 'Bundle the API' }] }),
          flag({ id: 'evf_k', itemType: 'hypothesis', itemId: 'hyp_k', status: 'resolved', resolution: 'kept', updatedAt: daysAgo(2), chain: hyp('hyp_k', 'Churn follows the price rise') }),
          flag({ id: 'evf_old', itemId: 'rec_old', status: 'resolved', resolution: 'withdrawn', updatedAt: daysAgo(9), chain: [{ kind: 'recommendation', id: 'rec_old', change: 'cites', label: 'Old idea' }] }),
          flag({ id: 'evf_h', itemId: 'rec_h', status: 'dismissed', resolution: 'held', updatedAt: daysAgo(1), chain: [{ kind: 'recommendation', id: 'rec_h', change: 'cites', label: 'Held one' }] }),
        ],
      },
    });
    await act(async () => void render(<EvidenceChangedSection wsId="ws_1" />));
    expect(await screen.findByText('Resolved in the last 7 days (2)')).toBeTruthy();
    const row = (label: string) => screen.getByText(label).closest('li') as HTMLElement;
    expect(within(row('Bundle the API')).getByText('Re-synthesized: withdrawn, nothing supports it any more')).toBeTruthy();
    expect(within(row('Churn follows the price rise')).getByText('Re-synthesized: it still holds')).toBeTruthy();
    expect(screen.queryByText('Old idea')).toBeNull();
    expect(screen.queryByText('Held one')).toBeNull();
    // Nothing open: no open-items count, and no buttons; the section still says what it is (council round 10, ui/F15).
    expect(screen.queryByText(/^Evidence changed \(/)).toBeNull();
    expect(screen.getByRole('heading', { name: 'Evidence changed' })).toBeTruthy();
    expect(screen.getByText('Nothing is flagged now.')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('a re-check acts on one fact: one button per cited fact, and each button names its fact, as "Still holds" does', async () => {
    const second = flag({
      id: 'evf_4', citedId: 'fnd_4', cause: 'fact_retracted',
      chain: [{ kind: 'finding', id: 'fnd_4', change: 'retracted', label: 'Globex: Globex has 3 tiers' }, { kind: 'recommendation', id: 'rec_1', change: 'cites', label: 'Lower the Pro price' }],
    });
    const sameFact = flag({ id: 'evf_5', cause: 'fact_stale', createdAt: '2026-11-23T09:00:00.000Z' });
    routes[`GET ${BASE}`] = () => ({ body: { flags: [flag(), second, sameFact] } });
    routes[`POST ${BASE}/evf_4/resynthesize`] = () => ({ body: { pipelineId: 'pip_1', taskId: 'tsk_1' } });
    await act(async () => void render(<EvidenceChangedSection wsId="ws_1" />));
    await screen.findByText('Evidence changed (1)');
    const rechecks = screen.getAllByRole('button', { name: /^Re-check/ }).map((b) => b.textContent);
    expect(rechecks).toEqual(['Re-check the fact "Acme Pro: Acme Pro costs $10 a month"', 'Re-check the fact "Globex: Globex has 3 tiers"']);
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Re-check the fact "Globex: Globex has 3 tiers"' })));
    expect(calls.filter((c) => c.method === 'POST').map((c) => c.path)).toEqual([`${BASE}/evf_4/resynthesize`]);
    const holds = screen.getAllByRole('button', { name: /^Still holds/ }).map((b) => b.textContent);
    // Round 9, ui/F14: two flags on one fact name their cause, so no two buttons read the same.
    expect(holds).toEqual([
      'Still holds (fact "Acme Pro: Acme Pro costs $10 a month", its screenshot changed)', 'Still holds (fact "Globex: Globex has 3 tiers")',
      'Still holds (fact "Acme Pro: Acme Pro costs $10 a month", not confirmed lately)',
    ]);
  });

  it('round 9, ui/F14: "Still holds" labels never collide (the cause, then a count for one cause twice)', () => {
    const a = flag({ id: 'evf_a', cause: 'fact_screenshot_changed' });
    const b = flag({ id: 'evf_b', cause: 'fact_screenshot_changed' });
    const c = flag({ id: 'evf_c', cause: 'fact_replaced' });
    const labels = [a, b, c].map((f) => stillHoldsLabel(f, [a, b, c]));
    expect(labels).toEqual([
      'Still holds (fact "Acme Pro: Acme Pro costs $10 a month", its screenshot changed, 1 of 2)',
      'Still holds (fact "Acme Pro: Acme Pro costs $10 a month", its screenshot changed, 2 of 2)',
      'Still holds (fact "Acme Pro: Acme Pro costs $10 a month", replaced)',
    ]);
    expect(stillHoldsLabel(a, [a])).toBe('Still holds');
  });

  it('after a 409 the button is enabled again once research state changes (a task ends)', async () => {
    const sources = liveBus();
    routes[`GET ${BASE}`] = () => ({ body: { flags: [flag({ id: 'evf_2', action: 'resynthesize', cause: 'fact_replaced' })] } });
    routes[`POST ${BASE}/evf_2/resynthesize`] = () => ({ status: 409, body: { error: 'research is running for this part of the business; try again when it has finished' } });
    await act(async () => void render(<EvidenceChangedSection wsId="ws_1" />));
    const button = () => screen.getByRole('button', { name: 'Re-synthesize' }) as HTMLButtonElement;
    await screen.findByRole('button', { name: 'Re-synthesize' });
    await act(async () => void fireEvent.click(button()));
    expect(button().disabled).toBe(true);
    expect(screen.getByText(/research is running/)).toBeTruthy();
    // The running research ends.
    await act(async () => sources.forEach((s) => s.fire({ type: 'task_status', workspaceId: 'ws_1', taskId: 'tsk_x', status: 'verified' })));
    expect(button().disabled).toBe(false);
    expect(screen.queryByText(/research is running/)).toBeNull();
  });

  it('council round 13, ui/F18: an item with any queued or open flag stays listed, with every action in progress', async () => {
    routes[`GET ${BASE}`] = () => ({
      body: {
        flags: [
          // Two actions in progress on one item: its own re-synthesis and a re-check of the parent's fact.
          flag({ id: 'evf_4', itemId: 'rec_4', status: 'queued', action: 'resynthesize', taskId: 'tsk_4', chain: [{ kind: 'recommendation', id: 'rec_4', change: 'cites', label: 'Queued item' }] }),
          flag({ id: 'evf_5', itemId: 'rec_4', citedId: 'fnd_8', status: 'queued', action: 'recheck_fact', taskId: 'tsk_5', chain: [{ kind: 'recommendation', id: 'rec_4', change: 'cites', label: 'Queued item' }] }),
          flag(),
        ],
      },
    });
    await act(async () => void render(<EvidenceChangedSection wsId="ws_1" />));
    expect(await screen.findByText('Evidence changed (2)')).toBeTruthy();
    const row = screen.getByText('Queued item').closest('.card') as HTMLElement;
    expect(within(row).getByText('Re-synthesizing')).toBeTruthy();
    expect(within(row).getByText('Re-checking the fact')).toBeTruthy();
    expect(within(row).getByText('task tsk_4')).toBeTruthy();
    expect(within(row).getByText('task tsk_5')).toBeTruthy();
    expect(within(row).queryByRole('button', { name: 'Still holds' })).toBeNull(); // nothing open on it to act on
    expect(screen.getByText('Lower the Pro price')).toBeTruthy();
  });

  it('council round 14, ui/F20: a queued flag\'s row says what changed, in words, with no button', async () => {
    const queued = flag({ id: 'evf_6', itemId: 'rec_6', status: 'queued', action: 'recheck_fact', taskId: 'tsk_6' });
    queued.chain = queued.chain.map((l) => (l.kind === 'recommendation' ? { ...l, id: 'rec_6', label: 'Queued row' } : l));
    routes[`GET ${BASE}`] = () => ({ body: { flags: [queued] } });
    await act(async () => void render(<EvidenceChangedSection wsId="ws_1" />));
    expect(await screen.findByText('Evidence changed (1)')).toBeTruthy();
    const row = screen.getByText('Queued row').closest('.card') as HTMLElement;
    for (const line of chainInWords(queued)) expect(within(row).getByText(line)).toBeTruthy();
    expect(within(row).getByText('Re-checking the fact')).toBeTruthy();
    expect(within(row).queryAllByRole('button')).toEqual([]);
  });

  it('after a 409 the button is enabled again when a run without tasks ends (a persona panel or flow ranking)', async () => {
    const sources = liveBus();
    routes[`GET ${BASE}`] = () => ({ body: { flags: [flag({ id: 'evf_2', action: 'resynthesize', cause: 'fact_replaced' })] } });
    routes[`POST ${BASE}/evf_2/resynthesize`] = () => ({ status: 409, body: { error: 'research is running for this part of the business; try again when it has finished' } });
    await act(async () => void render(<EvidenceChangedSection wsId="ws_1" />));
    const button = () => screen.getByRole('button', { name: 'Re-synthesize' }) as HTMLButtonElement;
    await screen.findByRole('button', { name: 'Re-synthesize' });
    await act(async () => void fireEvent.click(button()));
    expect(button().disabled).toBe(true);
    // A run that is still running changes nothing.
    await act(async () => sources.forEach((s) => s.fire({ type: 'run_status', workspaceId: 'ws_1', agentRunId: 'run_p', status: 'running' })));
    expect(button().disabled).toBe(true);
    // The persona panel's run ends: no task_status follows.
    await act(async () => sources.forEach((s) => s.fire({ type: 'run_status', workspaceId: 'ws_1', agentRunId: 'run_p', status: 'done' })));
    expect(button().disabled).toBe(false);
    expect(screen.queryByText(/research is running/)).toBeNull();
  });

  it('after a 409 on a child item citing a parent fact, the button is usable again when the parent\'s run ends (its events never reach the child)', async () => {
    const sources = liveBus();
    const CHILD = '/api/workspaces/ws_child/evidence-flags';
    // The re-check of the parent's fact runs in the parent: the child hears nothing of it.
    routes[`GET ${CHILD}`] = () => ({ body: { flags: [flag({ id: 'evf_2', workspaceId: 'ws_child' })] } });
    routes[`POST ${CHILD}/evf_2/resynthesize`] = () => ({ status: 409, body: { error: 'research is running for this part of the business; try again when it has finished' } });
    await act(async () => void render(<EvidenceChangedSection wsId="ws_child" />));
    const button = () => screen.getByRole('button', { name: 'Re-check the fact' }) as HTMLButtonElement;
    await screen.findByRole('button', { name: 'Re-check the fact' });
    vi.useFakeTimers();
    try {
      await act(async () => void fireEvent.click(button()));
      expect(button().disabled).toBe(true);
      expect(screen.getByText(/research is running/)).toBeTruthy();
      // The parent's re-check ends: its events carry the parent's id, which the child's stream drops.
      await act(async () => sources.forEach((s) => s.fire({ type: 'run_status', workspaceId: 'ws_parent', agentRunId: 'run_p', status: 'done' })));
      await act(async () => void vi.advanceTimersByTime(RETRY_AFTER_MS));
      expect(button().disabled).toBe(false);
      // The reason stays until the next try.
      expect(screen.getByText(/research is running/)).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it('a re-check queued in the parent links to the task on the parent\'s Research page, and the child hears the parent\'s task end', async () => {
    const sources = liveBus();
    const CHILD = '/api/workspaces/ws_child/evidence-flags';
    const task = (status: string) => ({ id: 'tsk_p', status, saved: [], runId: 'rrun_p', workspaceId: 'ws_parent' });
    // The item's re-check is queued in the parent; the item has another flag still open, so it is listed.
    let flags = [
      flag({ id: 'evf_2', workspaceId: 'ws_child', status: 'queued', taskId: 'tsk_p', task: task('running') }),
      flag({ id: 'evf_3', workspaceId: 'ws_child', citedId: 'fnd_4', action: 'resynthesize', cause: 'fact_replaced' }),
    ];
    routes[`GET ${CHILD}`] = () => ({ body: { flags } });
    await act(async () => void render(<EvidenceChangedSection wsId="ws_child" />));
    expect((await screen.findByText('task tsk_p')).getAttribute('href')).toBe('#/w/ws_parent/research/rrun_p/tsk_p');
    expect(sources.some((s) => s.url.includes('ws_parent'))).toBe(true);
    // The parent's task ends: only the parent's stream carries it.
    flags = [{ ...flags[0]!, status: 'resolved', resolution: 'rechecked', task: task('verified') }, flags[1]!];
    const loads = () => calls.filter((c) => c.method === 'GET' && c.path === CHILD).length;
    const before = loads();
    await act(async () => sources.filter((s) => s.url.includes('ws_parent')).forEach((s) => s.fire({ type: 'task_status', workspaceId: 'ws_parent', taskId: 'tsk_p', status: 'verified' })));
    expect(loads()).toBeGreaterThan(before);
    expect(screen.queryByText('task tsk_p')).toBeNull();
  });

  it('a 409 because the flag is no longer open reloads the flags: the item leaves the list', async () => {
    let closed = false;
    routes[`GET ${BASE}`] = () => ({ body: { flags: [flag({ id: 'evf_2', action: 'resynthesize', cause: 'fact_replaced', status: closed ? 'dismissed' : 'open' })] } });
    routes[`POST ${BASE}/evf_2/resynthesize`] = () => {
      closed = true; // dismissed in another tab
      return { status: 409, body: { error: "evidence flag 'evf_2' is dismissed; only an open flag can be acted on" } };
    };
    await act(async () => void render(<EvidenceChangedSection wsId="ws_1" />));
    await act(async () => void fireEvent.click(await screen.findByRole('button', { name: 'Re-synthesize' })));
    expect(screen.queryByText('Evidence changed (1)')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Re-synthesize' })).toBeNull();
  });

  it('says so when the flags cannot be loaded, instead of hiding the section', async () => {
    routes[`GET ${BASE}`] = () => ({ status: 500, body: { error: 'database is locked' } });
    await act(async () => void render(<EvidenceChangedSection wsId="ws_1" />));
    expect(await screen.findByText(/Could not load the evidence-changed flags/)).toBeTruthy();
  });

  it('the views never call fetch themselves', () => {
    for (const f of ['EvidenceChanged', 'Strategy', 'ReviewQueue', 'Personas', 'Competitors', 'Hypotheses', 'Flows', 'FlowDetail']) {
      const src = readFileSync(`web/src/views/${f}.tsx`, 'utf8');
      expect(src, f).not.toMatch(/\bfetch\(|from '\.\.\/logic\/api/);
    }
  });
});

describe('round 8, ui/F13: a resolution is worded by the action that resolved it', () => {
  const done = (action: FlagView['action'], resolution: FlagView['resolution'], over: Partial<FlagView> = {}) =>
    flag({ action, status: 'resolved', resolution, itemType: action === 'rewalk' ? 'flow' : 'recommendation', ...over });

  it('a flow walked again says so, never "Re-synthesized"', () => {
    expect(resolvedText(done('rewalk', 'kept'))).toBe('Walked again: still the same flow');
    expect(resolvedText(done('rewalk', 'revised'))).toBe('Walked again: revised');
    expect(resolvedText(done('resynthesize', 'kept'))).toBe('Re-synthesized: it still holds');
    expect(resolvedText(done('resynthesize', 'revised'))).toBe('Re-synthesized: revised');
    expect(resolvedText(done('resynthesize', 'withdrawn'))).toBe('Re-synthesized: withdrawn, nothing supports it any more');
    expect(resolvedText(done('recheck_fact', 'rechecked'))).toBe('The fact was re-checked');
  });

  it('the version a walk replaced is named "Walked again from"; a re-synthesized item "Re-synthesized from"', () => {
    const walked = done('rewalk', 'revised', {
      itemId: 'flw_1', taskId: 'tsk_9', task: { id: 'tsk_9', status: 'verified', saved: ['flw_2'], runId: 'rrun_9' },
      chain: [{ kind: 'artifact', id: 'art_1', change: 'new_capture', label: 'Step 1' }, { kind: 'flow', id: 'flw_1', change: 'cites', label: 'Acme sign-up' }],
    });
    expect(replacedItem([walked], 'flw_2')).toEqual({ id: 'flw_1', label: 'Acme sign-up', text: 'Walked again from "Acme sign-up"' });
    const resynthesized = done('resynthesize', 'revised', { taskId: 'tsk_8', task: { id: 'tsk_8', status: 'verified', saved: ['rec_2'], runId: 'rrun_8' } });
    expect(replacedItem([resynthesized], 'rec_2')).toMatchObject({ text: 'Re-synthesized from "Lower the Pro price"' });
  });
});

describe('round 8, ui follow-up: an item whose own link is withheld is named neutrally in the review queue', () => {
  it('an open row and a resolved row say "an item you can\'t see here", never "withheld"', async () => {
    const hidden = [{ kind: 'finding' as const, id: 'fnd_3', change: 'replaced_by' as const, label: 'Acme Pro costs $10' }, { kind: 'persona' as const, id: 'per_s', change: 'cites' as const, label: 'withheld', withheld: true as const }];
    routes[`GET ${BASE}`] = () => ({
      body: {
        flags: [
          flag({ id: 'evf_o', itemType: 'persona', itemId: 'per_s', cause: 'fact_replaced', action: 'resynthesize', chain: hidden }),
          flag({ id: 'evf_r', itemType: 'persona', itemId: 'per_t', status: 'resolved', resolution: 'kept', action: 'resynthesize', updatedAt: new Date().toISOString(), chain: [hidden[0]!, { ...hidden[1]!, id: 'per_t' }] }),
        ],
      },
    });
    await act(async () => void render(<EvidenceChangedSection wsId="ws_1" />));
    expect(await screen.findByText('Resolved in the last 7 days (1)')).toBeTruthy();
    expect(screen.getAllByText("an item you can't see here")).toHaveLength(2);
    expect(screen.queryByText('withheld')).toBeNull();
    expect(itemName(flag({ itemId: 'rec_1' }))).toBe('Lower the Pro price');
    expect(itemName(flag({ itemId: 'rec_x' }))).toBe('rec_x'); // the chain does not end at the item
  });
});
