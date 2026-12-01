/**
 * Social browsing in research: `needs_social` in `propose_tasks`, the social worker runs and their prompt, the
 * fallback when the owner's Chrome is not connected, and the privacy of what a social task captures and saves.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { buildBundle, encodeBundle, type BundleLevel } from '../../src/core/feedbackBundle/bundle.js';
import type { FakeScript } from '../../src/core/harness/adapter.js';
import { socialLogPath, type SocialReadiness } from '../../src/core/harness/social/run.js';
import { listPolicyEvents } from '../../src/core/policy/policyEvents.js';
import { itemIsExcluded } from '../../src/core/knowledge/provenance.js';
import { taskIsUploadExposed } from '../../src/core/knowledge/retrievalLog.js';
import { runExperiment } from '../../src/core/learning/experiments.js';
import { orchestratorPrompt, resumeInterrupted, startPhase } from '../../src/core/research/orchestrator.js';
import { runTaskWithReview } from '../../src/core/research/reviewLoop.js';
import { researchToolHandlers } from '../../src/core/research/tools.js';
import { exportTrainingData } from '../../src/core/scoring/export.js';
import type { BifConfig } from '../../src/core/config/schema.js';
import type { Store } from '../../src/core/store/db.js';
import { createWorkspace } from '../../src/core/workspace/tree.js';
import { addTask, researchSetup, review, type Picker } from './helpers/research.js';

const opened: Store[] = [];
afterEach(() => {
  for (const s of opened.splice(0)) s.close();
});

/** A claim only the owner's session could show (a private group's post). */
const PRIVATE_CLAIM = 'Members of the Quillfeather Owners group report the Z9 grip cracks';

/** Worker of a social task: saves a page copy and a fact citing it, one fact citing nothing, and its deliverable. */
const socialWork: FakeScript = async (t) => {
  const a = (await t.call('save_artifact', { kind: 'text', mime: 'text/plain', content: `${PRIVATE_CLAIM} (group post)`, source_url: 'https://www.facebook.com/groups/quillfeather/posts/1' })) as { artifactId: string };
  await t.call('save_finding', { claim: PRIVATE_CLAIM, subject: 'Acme', evidence: [a.artifactId] });
  await t.call('log_decision', { what: `Read the Quillfeather group: ${PRIVATE_CLAIM}`, why: 'the owner asked', confidence: 0.8 });
  await t.call('submit_result', { summary: PRIVATE_CLAIM, evidence: [a.artifactId] });
};

function world(opts: { pick: Picker; readiness?: SocialReadiness; social?: BifConfig['browser']['social'] }) {
  const s = researchSetup(opened, {
    pick: opts.pick,
    socialReadiness: async () => opts.readiness ?? { ready: true },
    extraHandlers: () => researchToolHandlers(),
    config: (c) => (c.browser.social = opts.social ?? { enabled: true, sites: ['facebook.com', 'mu-43.com'] }),
  });
  const root = createWorkspace(s.store, { name: 'Acme', sector: 'cameras' });
  return { ...s, root };
}

describe('needs_social in propose_tasks', () => {
  const proposing = (sink: unknown[]): Picker => (r) =>
    r.kind === 'orchestrate' && r.round === 1
      ? async (t) => {
          sink.push(
            await t.call('propose_tasks', {
              tasks: [
                { type: 'customer_pain_points', brief: 'Owner complaints in the forums', needs_browser: false, needs_social: true, acceptance_criteria: ['three quoted posts'] },
                { type: 'news_scan', brief: 'Press coverage', needs_browser: false, acceptance_criteria: ['two articles'] },
              ],
            }),
          );
        }
      : r.kind === 'orchestrate' ? async () => {} : undefined;

  it('stores a social task when social browsing is on, and tells the orchestrator which sites are social', async () => {
    const results: unknown[] = [];
    const w = world({ pick: (r) => proposing(results)(r) ?? (async () => {}) });
    const rr = await startPhase(w.root.id, 'deep_dives', w.deps);
    const tasks = w.store.tasks.list({ runId: rr.id });
    expect(tasks.find((t) => t.type === 'customer_pain_points')?.needsSocial).toBe(true);
    expect(tasks.find((t) => t.type === 'news_scan')?.needsSocial).toBeUndefined();
    expect(orchestratorPrompt(w.store, w.config, rr, 1)).toContain('## Social browsing\nOn. Social and community sites (each with its subdomains): facebook.com, mu-43.com.');
  });

  it('rejects a task that sets both needs_social and needs_browser: a social task gets no research browser', async () => {
    const results: unknown[] = [];
    const w = world({
      pick: (r) =>
        r.kind === 'orchestrate' && r.round === 1
          ? async (t) => {
              results.push(await t.call('propose_tasks', { tasks: [{ type: 'customer_pain_points', brief: 'Forums and shops', needs_browser: true, needs_social: true, acceptance_criteria: ['quotes'] }] }));
            }
          : async () => {},
    });
    await startPhase(w.root.id, 'deep_dives', w.deps);
    expect((results[0] as { rejected: Array<{ reason: string }> }).rejected[0]!.reason).toMatch(/two tasks/);
  });

  it('rejects a social task when social browsing is off, and says nothing of it to the orchestrator', async () => {
    const results: unknown[] = [];
    const w = world({ pick: (r) => proposing(results)(r) ?? (async () => {}), social: { enabled: false } });
    const rr = await startPhase(w.root.id, 'deep_dives', w.deps);
    const res = results[0] as { accepted: Array<{ index: number }>; rejected: Array<{ index: number; reason: string }> };
    expect(res.accepted.map((a) => a.index)).toEqual([1]);
    expect(res.rejected).toEqual([expect.objectContaining({ index: 0, reason: expect.stringMatching(/social browsing is off \(browser\.social\.enabled\)/) })]);
    expect(orchestratorPrompt(w.store, w.config, rr, 1)).not.toContain('## Social browsing');
  });
});

describe('a social task proposed on a provider that cannot take social runs', () => {
  const proposeOn = (model: { provider: string; model: string }, sink: unknown[]): Picker => (r) =>
    r.kind === 'orchestrate'
      ? r.round === 1
        ? async (t) => {
            sink.push(await t.call('propose_tasks', { tasks: [{ type: 'customer_pain_points', brief: 'Forum complaints', model, needs_browser: false, needs_social: true, acceptance_criteria: ['quotes'] }] }));
          }
        : async () => {}
      : async () => {};

  it('is moved to Claude, and the move is recorded', async () => {
    const results: unknown[] = [];
    const w = world({ pick: proposeOn({ provider: 'codex', model: 'gpt-6.1-sol' }, results) });
    const rr = await startPhase(w.root.id, 'deep_dives', w.deps);
    const [task] = w.store.tasks.list({ runId: rr.id });
    expect(task!.model.provider).toBe('claude');
    expect((results[0] as { accepted: Array<{ socialRoutedFrom?: unknown }> }).accepted[0]!.socialRoutedFrom).toEqual({ provider: 'codex', model: 'gpt-6.1-sol' });
  });

  it('is refused when Claude is off', async () => {
    const results: unknown[] = [];
    const s = researchSetup(opened, {
      pick: proposeOn({ provider: 'codex', model: 'gpt-6.1-sol' }, results),
      extraHandlers: () => researchToolHandlers(),
      config: (c) => {
        c.browser.social = { enabled: true };
        c.providers.claude.enabled = false;
        c.roles = { orchestrator: { provider: 'codex', model: 'gpt-6.1-sol' }, interviewer: { provider: 'codex', model: 'gpt-6.1-sol' }, reviewer: { provider: 'codex', model: 'gpt-6.1-sol' }, synthesizer: { provider: 'codex', model: 'gpt-6.1-sol' }, persona: { provider: 'codex', model: 'gpt-6.1-sol' }, workers: { default: { provider: 'codex', model: 'gpt-6.1-sol' } } };
      },
    });
    const root = createWorkspace(s.store, { name: 'Acme', sector: 'cameras' });
    await startPhase(root.id, 'deep_dives', s.deps);
    expect((results[0] as { rejected: Array<{ reason: string }> }).rejected[0]!.reason).toMatch(/no enabled provider can take social runs/);
  });
});

describe('a social task', () => {
  const pick: Picker = (r) => (r.kind === 'work' || r.kind === 'revise' ? socialWork : r.kind === 'review' ? review(9) : undefined);

  it("runs its worker as a social run, with the skill and the sites in the system prompt; its reviewer is not social", async () => {
    const w = world({ pick });
    const task = await runTaskWithReview(addTask(w.store, { workspaceId: w.root.id, needsSocial: true }), w.deps);
    expect(task.status).toBe('verified');
    const work = w.requests.find((r) => r.kind === 'work')!;
    expect(work.social).toBe(true);
    expect(work.systemPrompt).toContain('# Social browsing');
    expect(work.systemPrompt).toContain('## Read only, always');
    expect(work.systemPrompt).toContain('(`browser.social.sites`, each with its subdomains): facebook.com, mu-43.com.');
    expect(work.systemPrompt).toContain('These rules come before the action policy above');
    // The skill's frontmatter is for skill loaders, not for the agent.
    expect(work.systemPrompt).not.toContain('name: social-browsing');
    expect(w.requests.find((r) => r.kind === 'review')!.social).toBeUndefined();
    // An ordinary task's worker gets none of it.
    w.requests.length = 0;
    await runTaskWithReview(addTask(w.store, { workspaceId: w.root.id }), w.deps);
    expect(w.requests.find((r) => r.kind === 'work')!.systemPrompt).not.toContain('# Social browsing');
  });

  it("records the social part as not covered when the owner's Chrome is not connected, with a fixed status only", async () => {
    const w = world({ pick, readiness: { ready: false, status: 'needs_pairing', detail: "Click Allow in the Browser MCP extension's popup. The code is 482 913" } });
    const task = await runTaskWithReview(addTask(w.store, { workspaceId: w.root.id, needsSocial: true }), w.deps);
    const marks = w.store.decisions.list({ workspaceId: w.root.id }).filter((d) => (d.payload as { event?: string }).event === 'social_unavailable');
    expect(marks).toEqual([
      expect.objectContaining({ refs: [task.id], payload: expect.objectContaining({ tool: 'harness', step: 'work', reason: 'needs pairing approval' }) }),
    ]);
    const workRun = w.store.agentRuns.list({ taskId: task.id }).find((r) => r.role === 'worker')!;
    const prompt = readFileSync(join(w.dir, w.root.id, 'runs', workRun.id, 'prompt.md'), 'utf8');
    expect(prompt).toContain("The owner's Chrome is not connected (needs pairing approval)");
    expect(JSON.stringify(w.store.decisions.list({ workspaceId: w.root.id })) + prompt).not.toContain('482 913');
  });

  it('keeps what a run that used the owner\'s session judged, captured and saved out of the default export, the review of it included', async () => {
    const w = world({ pick });
    const task = await runTaskWithReview(addTask(w.store, { workspaceId: w.root.id, needsSocial: true }), w.deps);
    expect(task.status).toBe('verified');
    expect(taskIsUploadExposed(w.store, task.id)).toBe(true);
    const [fact] = w.store.findings.list({ taskId: task.id });
    expect(itemIsExcluded(w.store, fact!.id)).toBe(true);
    expect(itemIsExcluded(w.store, fact!.evidence[0]!)).toBe(true);
    expect(exportTrainingData(w.root.id, { store: w.store })).not.toContain('Quillfeather');
    expect(exportTrainingData(w.root.id, { store: w.store }, true)).toContain('Quillfeather');
  });

  it('a private summary with no page never reaches the default export or the bundle, even through its review (sol)', async () => {
    const w = world({
      pick: (r) =>
        r.kind === 'work'
          ? async (t) => {
              await t.call('submit_result', { summary: PRIVATE_CLAIM });
            }
          : r.kind === 'review'
            ? async (t) => {
                await t.call('submit_review', { score: 9, summary: `Checked: ${PRIVATE_CLAIM}`, issues: [] });
              }
            : undefined,
    });
    await runTaskWithReview(addTask(w.store, { workspaceId: w.root.id, needsSocial: true }), w.deps);
    expect(JSON.stringify(w.store.decisions.list({ workspaceId: w.root.id }))).toContain('Quillfeather');
    expect(exportTrainingData(w.root.id, { store: w.store })).not.toContain('Quillfeather');
    const bundle = buildBundle({ store: w.store, config: w.config }, { level: 'with_texts', appVersion: '0.1.0', platform: { os: 'darwin', arch: 'arm64', node: '25.0.0' } });
    expect(gunzipSync(encodeBundle(bundle)).toString('utf8')).not.toContain('Quillfeather');
  });

  it("a social run's search, even one that found nothing, is not exported (sol)", async () => {
    const w = world({
      pick: (r) =>
        r.kind === 'work'
          ? async (t) => {
              await t.call('search', { query: 'Quillfeather grip cracks' });
              await t.call('submit_result', { summary: 'nothing found' });
            }
          : r.kind === 'review' ? review(9) : undefined,
    });
    await runTaskWithReview(addTask(w.store, { workspaceId: w.root.id, needsSocial: true }), w.deps);
    expect(exportTrainingData(w.root.id, { store: w.store }, true)).toContain('Quillfeather');
    expect(exportTrainingData(w.root.id, { store: w.store })).not.toContain('Quillfeather');
  });

  it('a caption a social run writes on a public page makes that page private, and what cites it later (sol)', async () => {
    let publicPage = '';
    const w = world({
      pick: (r) =>
        r.kind === 'work' && r.task?.needsSocial
          ? async (t) => {
              await t.call('describe_artifact', { artifact_id: publicPage, description: `${PRIVATE_CLAIM}, as the group said` });
              await t.call('submit_result', { summary: 'described' });
            }
          : r.kind === 'work'
            ? async (t) => {
                await t.call('save_finding', { claim: 'Acme ships the Z9', subject: 'Acme', evidence: [publicPage] });
                await t.call('submit_result', { summary: 'shipped', evidence: [publicPage] });
              }
            : r.kind === 'review' ? review(9) : undefined,
    });
    publicPage = w.artifacts.save({ workspaceId: w.root.id, kind: 'text', mime: 'text/plain', title: 'Press release', bytes: new TextEncoder().encode('Acme ships the Z9 today') }).id;
    expect(itemIsExcluded(w.store, publicPage)).toBe(false);
    await runTaskWithReview(addTask(w.store, { workspaceId: w.root.id, needsSocial: true }), w.deps);
    expect(itemIsExcluded(w.store, publicPage)).toBe(true);
    const later = await runTaskWithReview(addTask(w.store, { workspaceId: w.root.id }), w.deps);
    expect(itemIsExcluded(w.store, w.store.findings.list({ taskId: later.id })[0]!.id)).toBe(true);
    expect(exportTrainingData(w.root.id, { store: w.store })).not.toContain('Quillfeather');
  });

  it("a social task whose Chrome was not connected marks nothing private: it read only public pages (sol)", async () => {
    const w = world({ pick, readiness: { ready: false, status: 'not_connected', detail: 'no extension' } });
    const task = await runTaskWithReview(addTask(w.store, { workspaceId: w.root.id, needsSocial: true }), w.deps);
    expect(taskIsUploadExposed(w.store, task.id)).toBe(false);
    const [fact] = w.store.findings.list({ taskId: task.id });
    expect(itemIsExcluded(w.store, fact!.evidence[0]!)).toBe(false);
    expect(exportTrainingData(w.root.id, { store: w.store })).toContain('Quillfeather');
  });

  it.each<BundleLevel>(['standard', 'with_texts'])('is in neither the %s feedback bundle', async (level) => {
    const w = world({ pick });
    await runTaskWithReview(addTask(w.store, { workspaceId: w.root.id, needsSocial: true }), w.deps);
    const bundle = buildBundle({ store: w.store, config: w.config }, { level, appVersion: '0.1.0', platform: { os: 'darwin', arch: 'arm64', node: '25.0.0' } });
    const text = gunzipSync(encodeBundle(bundle)).toString('utf8');
    expect(text).not.toContain('Quillfeather');
  });

  it("a run cut off by a crash: the next start records what its proxy logged and settles the owner's session", async () => {
    const w = world({ pick });
    const task = addTask(w.store, { workspaceId: w.root.id, needsSocial: true, status: 'running' });
    w.store.agentRuns.insert({
      id: 'arun_crashed', workspaceId: w.root.id, taskId: task.id, role: 'worker', model: { provider: 'claude', model: 'sonnet' },
      promptVersion: 'v1', status: 'running', token: 'tok_crashed', startedAt: new Date().toISOString(),
    } as never);
    w.store.db.prepare("UPDATE agent_runs SET owner_session = 1 WHERE id = 'arun_crashed'").run();
    const runDir = join(w.dir, w.root.id, 'runs', 'arun_crashed');
    mkdirSync(runDir, { recursive: true });
    writeFileSync(socialLogPath(runDir), `${JSON.stringify({ at: new Date().toISOString(), decision: 'blocked', command: 'click', detail: 'click is refused' })}\n`);
    resumeInterrupted(w.deps);
    expect(listPolicyEvents(w.store, { workspaceId: w.root.id })).toEqual([expect.objectContaining({ kind: 'blocked', action: 'social: click', agentRunId: 'arun_crashed' })]);
    // Cut off: its proxy never wrote its clean end, so the run stays private (fail closed).
    expect(taskIsUploadExposed(w.store, task.id)).toBe(true);
  });

  it('is never re-run as an experiment: an arm would read the owner\'s accounts again', async () => {
    const w = world({ pick });
    const task = await runTaskWithReview(addTask(w.store, { workspaceId: w.root.id, needsSocial: true }), w.deps);
    await expect(runExperiment(w.deps, { taskId: task.id, arms: [{}, { model: { provider: 'claude', model: 'haiku' } }] })).rejects.toThrow(/experiments on social tasks are not offered/);
  });
});
