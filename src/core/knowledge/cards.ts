/**
 * Computed cards (design §10; decision 6): assembled by code at query time from reviewed records,
 * within the caller's scope and budget. No agent writes a card; nothing here is stored.
 *
 * Entity card: name, kind, aliases (upload-only aliases marked), home node; typed records (competitor
 * ratings, persona segment and top fields, symptom detail and its hypotheses); the top current usable
 * facts, one line each `[id] claim (confirmed <date>, n sources)`, ranked by recommendations citing
 * them, recency of confirmation, confirm count; the last replacements / retractions (ids only);
 * relations by type (`neighbours`, live edges only); flows from captures; and a final line saying what
 * was left out and how to get it.
 *
 * Node card: scope and audiences, profile keys, symptoms and strengths, the entities with the most
 * current facts, top recommendations, counts (facts current / stale / history, artifacts) and the last
 * research run.
 *
 * Every line carries the ids whose text it shows (`refs`, for the retrieval log), the pieces of text it renders (an
 * entity name's reference, the captures behind a flow name; `pieces`, council round 16) and its upload flag; an
 * upload-derived line is marked `[upload]`.
 */
import type { Store } from '../store/db.js';
import { isHidden } from '../stakeholders/personas.js';
import type { Entity, Finding, RetrievalResultRef } from '../types.js';
// Planted-defect audits: a plant run reads the planted item's own text as planted (`env.overlay`), here too.
import { overlayPersona, overlayText } from '../learning/plants/overlay.js';
import { audiencesOf, scopeOf } from '../workspace/tree.js';
import { entityNames, getEntity } from './entities.js';
import { factFreshness } from './facts.js';
import { capturePiece, entityIsUploadOnly, entityNamePiece, itemIsUploadDerived, piecesUploadDerived, servedIsUploadDerived, type ServedPiece } from './provenance.js';
import {
  aroundVisible, artifactVisibleSql, day, factVisibleSql, internalWithheld, isCrossNodeCausal, recordVisibleSql, relationSourceNode, visParams, type ReadEnv, type Recover,
} from './readCommon.js';
import { neighbours, type Edge } from './relations.js';
import type { KnowledgeScope, ScopeMode } from './scope.js';
import { encodeCursor } from './budget.js';
import { boundedText, laterPageNeed } from './paging.js';
import { servedLine } from './texts.js';
import { factUsableSql, outputUsableSql } from './usable.js';
import { captureServedSql } from '../stakeholders/withheld.js'; // stakeholder personas

export type CardLine = {
  text: string; refs: RetrievalResultRef[]; upload: boolean;
  /** The pieces of text the line renders (`RetrievalEntry.pieces`): listed where the line is built. */
  pieces?: ServedPiece[];
};

export type Card = {
  /** Identity only (paging rework): id, name (bounded), kind, home node; served on a card's first page. */
  header: Record<string, unknown>;
  headerRefs: RetrievalResultRef[];
  headerUpload: boolean;
  /** The pieces the header renders (the entity's name). */
  headerPieces: ServedPiece[];
  /** What the card is of (its entity, or its node as a `workspace` ref): listed with every line served (`cardPageLines`). */
  subject: RetrievalResultRef;
  /**
   * What the header leaves out, served as the card's first lines (paging rework): a name too long for the
   * header, aliases (entity); scope, description and audiences (node). Not part of briefings.
   */
  detail: CardLine[];
  /** Lines in priority order. */
  lines: CardLine[];
};

/** JSON characters of a name in a card or response header (`boundedText`). */
export const HEADER_NAME_JSON = 200;

/**
 * The lines a card is paged by: its detail lines, then its lines, each listing the card's subject too, so
 * a page that serves only lines with no item of their own (a profile key, a count, an ids-only change)
 * still logs whose card it served (§12, §13).
 */
export function cardPageLines(card: Pick<Card, 'detail' | 'lines' | 'subject'>): CardLine[] {
  return [...card.detail, ...card.lines].map((l) => ({ ...l, refs: l.refs.some((r) => r.id === card.subject.id) ? l.refs : [...l.refs, card.subject] }));
}

/** A name for a header, bounded (`boundedText`); a name cut there is served whole as a detail line too. */
function headerName(name: string, detail: CardLine[], refs: RetrievalResultRef[] = [], upload = false, pieces: ServedPiece[] = []): string {
  const shown = boundedText(name, HEADER_NAME_JSON);
  if (shown !== name) detail.push({ text: `name: ${name}`, refs, upload, pieces });
  return shown;
}

/** Facts shown on one entity card before the "left out" line (the rest: `search` with `entity_id`). */
export const CARD_MAX_FACTS = 15;
const CARD_MAX_NAMES_PER_TYPE = 10;
const LINE_TEXT = 300;

const mark = (line: CardLine): CardLine => (line.upload ? { ...line, text: `${line.text} [upload]` } : line);

function groupOf(store: Store, id: string): string[] {
  return (
    store.db
      .prepare(`WITH RECURSIVE grp(id) AS (SELECT ? UNION SELECT e.id FROM entities e JOIN grp ON e.merged_into_id = grp.id) SELECT id FROM grp`)
      .all(id) as Array<{ id: string }>
  ).map((r) => r.id);
}

/** Facts of an entity (survivor + merged rows) that are current, usable and visible; best first. */
export function cardFacts(store: Store, view: KnowledgeScope, mode: ScopeMode, group: string[]): Finding[] {
  const rows = store.db
    .prepare(
      `SELECT f.id AS id FROM findings f
       WHERE f.entity_id IN (SELECT value FROM json_each(:grp)) AND ${factUsableSql('f')} AND ${factVisibleSql('f')}
       ORDER BY (SELECT COUNT(*) FROM recommendations r, json_each(r.finding_ids) j WHERE j.value = f.id) DESC,
                COALESCE(f.last_confirmed_at, f.first_seen_at, f.created_at) DESC, f.confirm_count DESC, f.rowid`,
    )
    .all({ grp: JSON.stringify(group), ...visParams(view, mode) }) as Array<{ id: string }>;
  return rows.map((r) => store.findings.get(r.id)!);
}

/** `[id] claim (confirmed <date>, n sources)` with stale / source / upload markers. */
export function factLine(env: ReadEnv, f: Finding): CardLine {
  const ws = env.scope.workspaceId;
  const fresh = factFreshness(env.store, f, env.config, env.now);
  const sources = new Set(f.evidence).size;
  const extra = [`confirmed ${day(f.lastConfirmedAt ?? f.firstSeenAt ?? f.createdAt)}`, `${sources} source${sources === 1 ? '' : 's'}`];
  if (fresh.stale) extra.push('stale');
  if (f.workspaceId !== ws) extra.push(`source ${f.workspaceId}`);
  return mark({
    text: `[${f.id}] ${servedLine(env.store, ws, overlayText(env.overlay, f.id, 'claim', f.claim), LINE_TEXT)} (${extra.join(', ')})`,
    refs: [{ id: f.id, kind: 'fact' }],
    upload: f.uploadDerived === true,
  });
}

/** Name of another entity for a relation line, with its refs and upload status. */
function otherName(env: ReadEnv, id: string): Required<CardLine> | undefined {
  try {
    const e = getEntity(env.store, env.scope, id);
    return {
      text: `${servedLine(env.store, env.scope.workspaceId, e.name, 120)} [${e.id}]`, refs: [{ id: e.id, kind: 'entity' }], upload: entityIsUploadOnly(env.store, e.id),
      pieces: [entityNamePiece(env.store, e.id, e.name)],
    };
  } catch {
    return undefined;
  }
}

function typedLines(env: ReadEnv, view: KnowledgeScope, mode: ScopeMode, group: string[]): CardLine[] {
  const { store } = env;
  const ws = env.scope.workspaceId;
  const p = { grp: JSON.stringify(group), ids: visParams(view, mode).ids };
  const ids = (table: string, usable: string) =>
    (store.db
      .prepare(`SELECT r.id AS id FROM ${table} r WHERE r.entity_id IN (SELECT value FROM json_each(:grp)) AND ${usable} AND ${recordVisibleSql('r')} ORDER BY r.rowid`)
      .all(p) as Array<{ id: string }>).map((r) => r.id);
  const out: CardLine[] = [];
  const src = (w: string) => (w !== ws ? ` (source ${w})` : '');
  for (const id of ids('competitors', outputUsableSql('r'))) {
    const c = store.competitors.get(id)!;
    const cmp = c.comparison;
    out.push(mark({
      text: `competitor [${c.id}]${c.site ? ` ${servedLine(store, ws, c.site, 80)}` : ''}: threat ${c.threat}/5, directness ${c.directness}/5; vs. this business: pricing ${cmp.pricing}, onboarding ${cmp.onboarding}, ux ${cmp.ux}, features ${cmp.features}${src(c.workspaceId)}`,
      refs: [{ id: c.id, kind: 'record' }], upload: itemIsUploadDerived(store, c.id),
    }));
  }
  for (const id of ids('personas', outputUsableSql('r'))) {
    const per = overlayPersona(env.overlay, store.personas.get(id)!);
    // A hidden stakeholder (stakeholder design §7): no profile field on the card. Nor, for a run that
    // follows former colleagues on the web, of a persona whose text is internal (stakeholder positions).
    const top = isHidden(per) || internalWithheld(env, per) ? [] : Object.entries(per.profile ?? {})
      .sort((a, b) => (b[1]?.confidence ?? 0) - (a[1]?.confidence ?? 0))
      .slice(0, 3)
      .map(([k, v]) => `${k}: ${servedLine(store, ws, v?.value ?? '', 80)}`);
    out.push(mark({
      text: `persona [${per.id}] segment "${servedLine(store, ws, per.segment, 80)}" (${per.audience ?? 'external'})${top.length ? `; ${top.join('; ')}` : ''}${src(per.workspaceId)}`,
      refs: [{ id: per.id, kind: 'record' }], upload: itemIsUploadDerived(store, per.id),
    }));
  }
  for (const id of ids('symptoms', '1')) {
    const s = store.symptoms.get(id)!;
    out.push(mark({
      text: `${s.kind} [${s.id}] ${servedLine(store, ws, s.title, 120)}: ${servedLine(store, ws, s.detail, 160)}${src(s.workspaceId)}`,
      refs: [{ id: s.id, kind: 'record' }], upload: itemIsUploadDerived(store, s.id),
    }));
    const hyps = store.db
      .prepare(`SELECT r.id AS id FROM symptom_hypotheses r WHERE r.symptom_id = :sym AND ${outputUsableSql('r')} AND ${recordVisibleSql('r')} ORDER BY r.confidence DESC, r.rowid`)
      .all({ sym: s.id, ids: p.ids }) as Array<{ id: string }>;
    for (const { id: hid } of hyps) {
      const h = store.symptomHypotheses.get(hid)!;
      out.push(mark({
        text: `  hypothesis [${h.id}] ${servedLine(store, ws, h.hypothesis, 200)} (confidence ${h.confidence}%)`,
        refs: [{ id: h.id, kind: 'record' }], upload: itemIsUploadDerived(store, h.id),
      }));
    }
  }
  return out;
}

function changeLines(store: Store, view: KnowledgeScope, mode: ScopeMode, group: string[]): CardLine[] {
  const rows = store.db
    .prepare(
      `SELECT f.id AS id, f.lifecycle AS lc,
         (SELECT n.id FROM findings n WHERE n.replaces_id = f.id AND n.lifecycle = 'current' ORDER BY n.version DESC LIMIT 1) AS next,
         (SELECT MAX(o.applied_at) FROM fact_observations o WHERE o.lineage_id = f.lineage_id AND o.status = 'applied' AND o.kind IN ('replace', 'retract')) AS at
       FROM findings f WHERE f.entity_id IN (SELECT value FROM json_each(:grp)) AND f.lifecycle IN ('replaced', 'retracted') AND ${factVisibleSql('f')}
       ORDER BY at DESC, f.rowid DESC LIMIT 5`,
    )
    .all({ grp: JSON.stringify(group), ...visParams(view, mode) }) as Array<{ id: string; lc: string; next: string | null; at: string | null }>;
  // Ids only: history claims are not shown on a card (expand the id for them).
  return rows.map((r) => ({
    text: r.lc === 'replaced' ? `changed [${r.id}] → [${r.next ?? '?'}]${r.at ? ` (${day(r.at)})` : ''}` : `retracted [${r.id}]${r.at ? ` (${day(r.at)})` : ''}`,
    refs: [],
    upload: false,
  }));
}

/**
 * Relation lines of an entity card. Which edges are listed is decided by `aroundVisible` (the request's
 * scope; its named causal case lists `causes` / `addresses` around a symptom or cause entity
 * tree-wide). A name is labelled `(source <node>)` when the record asserting its edge lives in another
 * node than the caller's; a causal edge shown across nodes also logs its edge and source record ids.
 */
function relationLines(env: ReadEnv, view: KnowledgeScope, mode: ScopeMode, survivor: Entity, group: Set<string>): { lines: CardLine[]; left: number } {
  const around: ReadEnv = { ...env, scope: view, mode };
  const edges = neighbours(env.store, view, survivor.id, { depth: 1, usableOnly: true, mode: 'tree' })
    .filter((e) => aroundVisible(around, { kind: 'relation', relation: e, anchor: survivor }));
  const byType = new Map<string, Array<{ other: string; edge: Edge }>>();
  for (const e of edges) {
    const out = group.has(e.fromEntityId);
    const other = out ? e.toEntityId : e.fromEntityId;
    const key = out ? `${e.type} →` : `← ${e.type}`;
    const list = byType.get(key) ?? [];
    if (!list.some((x) => x.other === other)) list.push({ other, edge: e });
    byType.set(key, list);
  }
  const lines: CardLine[] = [];
  let left = 0;
  for (const [type, others] of byType) {
    const names: CardLine[] = [];
    for (const { other, edge } of others.slice(0, CARD_MAX_NAMES_PER_TYPE)) {
      const n = otherName(env, other);
      if (!n) continue;
      const src = relationSourceNode(env.store, edge);
      const label = src && src !== env.scope.workspaceId ? ` (source ${src})` : '';
      const causal = isCrossNodeCausal(edge, survivor);
      names.push({
        text: `${n.text}${label}`,
        refs: [...n.refs, ...(causal ? [{ id: edge.id, kind: 'relation' }, { id: edge.sourceId, kind: edge.sourceKind }] : [])],
        upload: n.upload || (causal && itemIsUploadDerived(env.store, edge.sourceId)),
        pieces: n.pieces,
      });
    }
    left += Math.max(0, others.length - CARD_MAX_NAMES_PER_TYPE);
    if (!names.length) continue;
    const upload = names.some((n) => n.upload);
    lines.push(mark({ text: `${type} ${names.map((n) => n.text).join(', ')}`, refs: names.flatMap((n) => n.refs), upload, pieces: names.flatMap((n) => n.pieces ?? []) }));
  }
  return { lines, left };
}

function flowLines(env: ReadEnv, view: KnowledgeScope, mode: ScopeMode, group: string[]): CardLine[] {
  const rows = env.store.db
    .prepare(
      `SELECT cap.id AS cap, cap.flow AS flow, cap.step AS step, cap.captured_at AS at, a.id AS art FROM artifact_captures cap JOIN artifacts a ON a.id = cap.artifact_id
       WHERE cap.entity_id IN (SELECT value FROM json_each(:grp)) AND cap.flow IS NOT NULL AND ${artifactVisibleSql('a')} AND ${captureServedSql('cap')}
       ORDER BY cap.captured_at DESC, cap.rowid DESC`,
    )
    .all({ grp: JSON.stringify(group), ...visParams(view, mode) }) as Array<{ cap: string; flow: string; step: number | null; at: string; art: string }>;
  const flows = new Map<string, { steps: Set<number>; last: string; arts: string[]; caps: string[] }>();
  for (const r of rows) {
    const f = flows.get(r.flow) ?? { steps: new Set<number>(), last: r.at, arts: [], caps: [] };
    if (r.step !== null) f.steps.add(r.step);
    if (!f.arts.includes(r.art)) f.arts.push(r.art);
    f.caps.push(r.cap);
    flows.set(r.flow, f);
  }
  return [...flows].map(([name, f]) => {
    // The flow name comes from the captures of these artifacts: served under their flags.
    const arts = f.arts.slice(0, 5);
    return mark({
      text: `flow "${servedLine(env.store, env.scope.workspaceId, name, 80)}": ${f.steps.size} step${f.steps.size === 1 ? '' : 's'}, last walked ${day(f.last)} (latest: ${arts[0]})`,
      refs: f.arts.map((id) => ({ id, kind: 'artifact' })),
      // The flow name and step numbers are the captures' own labels (council round 16, privacy/F10), judged by their
      // writers as well as the rows' flags (council round 17).
      upload: f.arts.some((id) => servedIsUploadDerived(env.store, id)) || piecesUploadDerived(env.store, f.caps.map(capturePiece)),
      pieces: f.caps.map(capturePiece),
    });
  });
}

/** The card of entity `entityId` (any id of the tree; a merged row resolves to its survivor). */
export function entityCard(env: ReadEnv, view: KnowledgeScope, mode: ScopeMode, entityId: string, maxFacts = CARD_MAX_FACTS): Card {
  const { store } = env;
  const ws = env.scope.workspaceId;
  const names = entityNames(store, env.scope, entityId);
  const e = names.entity;
  const group = groupOf(store, e.id);
  const headerRefs: RetrievalResultRef[] = [{ id: e.id, kind: 'entity' }];
  for (const a of names.aliases) headerRefs.push(a.ref);
  const detail: CardLine[] = [];
  const namePiece = entityNamePiece(store, e.id, e.name);
  const header = {
    entity: {
      id: e.id,
      name: headerName(servedLine(store, ws, e.name, 200), detail, [{ id: e.id, kind: 'entity' }], names.uploadOnly, [namePiece]),
      kind: e.kind,
      home: e.workspaceId,
      ...(names.uploadOnly ? { upload: true } : {}),
    },
  };
  // Aliases are lines (paging rework: the header is identity only), each with its row and upload mark.
  for (const a of names.aliases) {
    detail.push({
      text: `alias: ${servedLine(store, ws, a.name, 120)}${a.uploadOnly ? ' [upload]' : ''}`,
      refs: [a.ref], upload: a.uploadOnly,
      // An alias's reference (`enr_`), or a merged row's own name (its ref is the row).
      pieces: [a.ref.kind === 'entity' ? entityNamePiece(store, a.ref.id, a.name) : { kind: 'name', id: a.ref.id }],
    });
  }
  const lines: CardLine[] = [...typedLines(env, view, mode, group)];
  const facts = cardFacts(store, view, mode, group);
  lines.push(...facts.slice(0, maxFacts).map((f) => factLine(env, f)));
  lines.push(...changeLines(store, view, mode, group));
  const rel = relationLines(env, view, mode, e, new Set(group));
  lines.push(...rel.lines);
  lines.push(...flowLines(env, view, mode, group));
  const left: string[] = [];
  if (facts.length > maxFacts) left.push(`${facts.length - maxFacts} more current facts (search with entity_id "${e.id}")`);
  if (rel.left) left.push(`${rel.left} more related entities (expand "${e.id}")`);
  lines.push({
    text: left.length
      ? `left out: ${left.join('; ')}. Unverified and history facts: search with include_unverified / include_history.`
      : 'nothing left out of this card for your scope. Unverified and history facts: search with include_unverified / include_history.',
    refs: [], upload: false,
  });
  return {
    header, headerRefs, headerUpload: names.uploadOnly || names.aliases.some((a) => a.uploadOnly), headerPieces: [namePiece], subject: { id: e.id, kind: 'entity' }, detail, lines,
  };
}

/** The card of node `view.workspaceId` within its own view (`mode` node) or the tree. */
export function nodeCard(env: ReadEnv, view: KnowledgeScope, mode: ScopeMode): Card {
  const { store } = env;
  const ws = env.scope.workspaceId;
  const node = store.workspaces.get(view.workspaceId)!;
  const sc = scopeOf(node);
  const p = visParams(view, mode);
  const detail: CardLine[] = [];
  const header = {
    node: {
      id: node.id,
      name: headerName(servedLine(store, ws, node.name, 200), detail),
      level: sc.level,
      ...(node.parentWorkspaceId ? { parent: node.parentWorkspaceId } : {}),
    },
    // Another node's card (read by id): labelled with its source node; it shows that node's own view.
    ...(node.id !== env.scope.workspaceId ? { source: node.id } : {}),
  };
  // Paging rework: the header is identity only; the node's scope, description and audiences are lines.
  detail.push({ text: `scope: ${servedLine(store, ws, sc.name, 200)}`, refs: [], upload: false });
  if (sc.description) detail.push({ text: `description: ${servedLine(store, ws, sc.description, 400)}`, refs: [], upload: false });
  detail.push({ text: `audiences: ${audiencesOf(node).join(', ')}`, refs: [], upload: false });
  const lines: CardLine[] = [];
  const profile = store.profiles.get(node.id)?.data ?? {};
  const keys = Object.keys(profile);
  // Re-gate (binding): one line per profile key (not one long line), so the card's cursor reaches every key.
  for (const k of keys) lines.push({ text: `profile key: ${servedLine(store, ws, k, 200)}`, refs: [], upload: false });

  // Counts (inside the scope predicate).
  const current = store.db
    .prepare(`SELECT f.id AS id FROM findings f WHERE ${factUsableSql('f')} AND ${factVisibleSql('f')}`)
    .all(p) as Array<{ id: string }>;
  const stale = current.filter((r) => factFreshness(store, store.findings.get(r.id)!, env.config, env.now).stale).length;
  const history = (store.db.prepare(`SELECT COUNT(*) AS n FROM findings f WHERE f.lifecycle IN ('replaced', 'retracted') AND ${factVisibleSql('f')}`).get(p) as { n: number }).n;
  const artifacts = (store.db.prepare(`SELECT COUNT(*) AS n FROM artifacts a WHERE ${artifactVisibleSql('a')}`).get(p) as { n: number }).n;
  lines.push({ text: `counts: facts ${current.length} current (${stale} stale), ${history} history; artifacts ${artifacts}`, refs: [], upload: false });

  const run = store.db
    .prepare('SELECT id, phase, status, started_at AS at FROM research_runs WHERE workspace_id = ? ORDER BY started_at DESC, rowid DESC LIMIT 1')
    .get(node.id) as { id: string; phase: string; status: string; at: string } | undefined;
  if (run) lines.push({ text: `last research run [${run.id}] ${run.phase} ${run.status}, started ${day(run.at)}`, refs: [], upload: false });

  const syms = store.db
    .prepare(`SELECT r.id AS id FROM symptoms r WHERE ${recordVisibleSql('r')} ORDER BY r.kind, r.rowid`)
    .all({ ids: p.ids }) as Array<{ id: string }>;
  for (const { id } of syms) {
    const s = store.symptoms.get(id)!;
    lines.push(mark({
      text: `${s.kind} [${s.id}] ${servedLine(store, ws, s.title, 160)}${s.workspaceId !== node.id ? ` (source ${s.workspaceId})` : ''}`,
      refs: [{ id: s.id, kind: 'record' }], upload: itemIsUploadDerived(store, s.id),
    }));
  }

  const ents = store.db
    .prepare(
      `SELECT e.id AS id, COUNT(f.id) AS n, MAX(COALESCE(f.last_confirmed_at, f.first_seen_at, f.created_at)) AS last FROM findings f
       JOIN entities e ON e.id = f.entity_id
       WHERE ${factUsableSql('f')} AND ${factVisibleSql('f')} GROUP BY e.id ORDER BY n DESC, last DESC, e.rowid LIMIT 8`,
    )
    .all(p) as Array<{ id: string; n: number; last: string }>;
  for (const r of ents) {
    try {
      const e = getEntity(store, env.scope, r.id);
      lines.push(mark({
        text: `entity ${servedLine(store, ws, e.name, 120)} (${e.kind}) [${e.id}]: ${r.n} current fact${r.n === 1 ? '' : 's'}, last confirmed ${day(r.last)}`,
        refs: [{ id: e.id, kind: 'entity' }], upload: entityIsUploadOnly(store, e.id), pieces: [entityNamePiece(store, e.id, e.name)],
      }));
    } catch {
      // not in this tree (cannot happen for visible facts)
    }
  }

  const recs = store.db
    .prepare(`SELECT r.id AS id FROM recommendations r WHERE ${outputUsableSql('r')} AND ${recordVisibleSql('r')} ORDER BY r.priority DESC, r.rowid LIMIT 5`)
    .all({ ids: p.ids }) as Array<{ id: string }>;
  for (const { id } of recs) {
    const r = store.recommendations.get(id)!;
    lines.push(mark({
      text: `recommendation [${r.id}] ${servedLine(store, ws, overlayText(env.overlay, r.id, 'title', r.title), 160)} (priority ${r.priority})`,
      refs: [{ id: r.id, kind: 'record' }], upload: itemIsUploadDerived(store, r.id),
    }));
  }
  lines.push({ text: 'more: search (scope "tree" for the rest of the business), get_card with an entity_id, list_changes', refs: [], upload: false });
  return { header, headerRefs: [], headerUpload: false, headerPieces: [], subject: { id: node.id, kind: 'workspace' }, detail, lines };
}

/** A node card line too big for a page: `read_workspace <node>` at that line, with the measured budget that holds it. */
export function nodeLineRecover(env: ReadEnv, workspaceId: string, scope: ScopeMode | undefined, card: Card) {
  const input: Record<string, unknown> = { workspace_id: workspaceId, ...(scope === 'tree' ? { scope } : {}) };
  const all = cardPageLines(card);
  return (index: number): Recover | undefined => {
    if (!env.keyFor || !env.pointerBudget) return undefined;
    const key = env.keyFor('read_workspace', input);
    const next = index + 1 < all.length ? encodeCursor({ key, offset: index + 1 }) : undefined;
    const m = env.pointerBudget(laterPageNeed('lines', all[index]!.text, next, all.length - index - 1), 'read_workspace');
    return m === undefined ? undefined : { kind: 'read_workspace_line', tool: 'read_workspace', input: { ...input, cursor: encodeCursor({ key, offset: index }), max_tokens: m } };
  };
}
