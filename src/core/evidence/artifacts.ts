import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, extname, join } from 'node:path';
import type { Store } from '../store/db.js';
import { newId } from '../store/repos.js';
import type { Artifact } from '../types.js';
import { sameTree } from '../workspace/tree.js';
// Knowledge store KS-1: captures, captions and url keys (design §8.1).
import { urlKey } from '../knowledge/extract/urlKey.js';
import { redactServed, stripFences } from '../knowledge/trust.js';
import { knowledgeRepos } from '../store/repos.js';
import { PRIVATE_TASK_TYPES } from '../research/phases.js'; // stakeholder personas

export const MAX_ARTIFACT_BYTES = 50 * 1024 * 1024;

export class ArtifactTooLargeError extends Error {
  constructor(readonly size: number) {
    super(
      `artifact is ${(size / 1024 / 1024).toFixed(1)} MB (${size} bytes); the limit is 50 MB (${MAX_ARTIFACT_BYTES} bytes)`,
    );
    this.name = 'ArtifactTooLargeError';
  }
}

export class ArtifactNotFoundError extends Error {
  constructor(readonly id: string) {
    super(`artifact '${id}' not found`);
    this.name = 'ArtifactNotFoundError';
  }
}

/** KS-7: the artifact row exists but its stored file was pruned (design §14) or is missing. */
export class ArtifactFileGoneError extends Error {
  constructor(readonly id: string) {
    super(`the stored file of artifact '${id}' is not available (pruned or missing); its description and extracted text remain`);
    this.name = 'ArtifactFileGoneError';
  }
}

export interface ArtifactMeta {
  workspaceId: string;
  kind: Artifact['kind'];
  mime: string;
  sourceUrl?: string;
  title?: string;
  flow?: string;
  step?: number;
  note?: string;
  // Knowledge store KS-1 (design §8.1): recorded on the capture row of this save.
  /** Caption; set on the artifact at first save, fills an empty one later, never overwrites. */
  description?: string;
  agentRunId?: string;
  taskId?: string;
  /** Research run. */
  runId?: string;
  entityId?: string;
}

/** The labels an artifact row serves (shown in cards, search hits and a flag's chain). */
export const SERVED_LABELS = ['sourceUrl', 'title', 'flow', 'step', 'note', 'description'] as const satisfies ReadonlyArray<keyof Artifact>;

/** The run and task that write an artifact's labels (a capture's, or a `describe_artifact` call's). */
export type LabelWriter = { agentRunId?: string | undefined; taskId?: string | undefined };

/** The hash a label write records of the value it wrote (`artifact_label_writes.value_sha256`). */
export const labelHash = (value: string | number): string => createHash('sha256').update(String(value)).digest('hex');

/** The columns of a capture row that hold the same labels as the artifact row (`SERVED_LABELS`). */
const CAPTURE_LABELS = [['source_url', 'sourceUrl'], ['title', 'title'], ['flow', 'flow'], ['step', 'step'], ['note', 'note'], ['description', 'description']] as const;

/**
 * The runs and tasks that wrote what artifact `artifactId`'s row serves now (review signals council rounds 7, 8 and
 * 11, privacy/F10): the capture that created the row (the first capture), every label write whose value the row still
 * holds (`artifact_label_writes`: a capture that created or filled the row, `describe_artifact`), and, for rows written
 * before migration 37, every capture row holding a label the row serves. The export's exclusion judges them
 * (`itemIsExposedOutput`, the one rule of reads and the export), and a flag keeps them for what its chain served (`keepServedUploadBit`).
 */
export function artifactLabelWriters(store: Store, artifactId: string): string[] {
  const out = new Set<string>();
  for (const s of artifactLabelSources(store, artifactId)) {
    if (s.agentRunId !== undefined) out.add(s.agentRunId);
    if (s.taskId !== undefined) out.add(s.taskId);
  }
  return [...out];
}

/** One record behind the labels an artifact row serves (`artifactLabelSources`): a label write or a capture, by id. */
export type LabelSource = { kind: 'label_write' | 'capture'; id: string; agentRunId?: string; taskId?: string };

/**
 * The records behind what artifact `artifactId`'s row serves now (`artifactLabelWriters`' rule, by record): the first
 * capture, every label write whose value the row still holds, and (rows written before migration 37) every capture
 * holding a label the row serves. A read lists them as the pieces it served (council round 15, direction A2), so the
 * label writes it got are judged later, not the row's labels then.
 */
export function artifactLabelSources(store: Store, artifactId: string): LabelSource[] {
  const a = store.artifacts.get(artifactId);
  if (!a) return [];
  type Row = { id: string; agent_run_id: string | null; task_id: string | null };
  const out: LabelSource[] = [];
  const add = (kind: LabelSource['kind'], w: Row) => {
    if (out.some((s) => s.id === w.id)) return;
    out.push({ kind, id: w.id, ...(w.agent_run_id !== null ? { agentRunId: w.agent_run_id } : {}), ...(w.task_id !== null ? { taskId: w.task_id } : {}) });
  };
  const captures = store.db
    .prepare('SELECT id, agent_run_id, task_id, source_url, title, flow, step, note, description FROM artifact_captures WHERE artifact_id = ? ORDER BY captured_at, rowid')
    .all(artifactId) as Array<Row & Record<(typeof CAPTURE_LABELS)[number][0], string | number | null>>;
  captures.forEach((c, i) => {
    if (i === 0 || CAPTURE_LABELS.some(([col, field]) => c[col] !== null && c[col] === a[field])) add('capture', c);
  });
  const writes = store.db.prepare('SELECT id, field, value_sha256, agent_run_id, task_id FROM artifact_label_writes WHERE artifact_id = ? ORDER BY rowid').all(artifactId) as Array<
    Row & { field: (typeof SERVED_LABELS)[number]; value_sha256: string }
  >;
  for (const w of writes) {
    const value = a[w.field];
    if (value !== undefined && value !== null && labelHash(value) === w.value_sha256) add('label_write', w);
  }
  return out;
}

/** The run and task of label source `id` of `kind` (a label write's or a capture's); `undefined` when it is not stored. */
export function labelSourceWriters(store: Store, kind: LabelSource['kind'], id: string): string[] | undefined {
  const table = kind === 'label_write' ? 'artifact_label_writes' : 'artifact_captures';
  const row = store.db.prepare(`SELECT agent_run_id AS run, task_id AS task FROM ${table} WHERE id = ?`).get(id) as { run: string | null; task: string | null } | undefined;
  return row ? [row.run, row.task].filter((x): x is string => x !== null) : undefined;
}

/** Result of one save (KS-1): the artifact, the capture row written, and whether the bytes were new. */
export type CaptureResult = { artifact: Artifact; captureId: string; created: boolean };

export type SaveArtifactInput = ArtifactMeta & { bytes: Uint8Array | string };
export type SaveArtifactFromPathInput = ArtifactMeta & { filePath: string };

const MIME_EXT: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/svg+xml': 'svg',
  'text/html': 'html',
  'text/plain': 'txt',
  'text/markdown': 'md',
  'text/csv': 'csv',
  'application/json': 'json',
  'application/pdf': 'pdf',
  'application/zip': 'zip',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
  'message/rfc822': 'eml',
  'multipart/related': 'mhtml',
};

const SAFE_SEGMENT = /^[A-Za-z0-9_-]+$/;

function extFor(mime: string, filePath?: string): string {
  const base = mime.split(';')[0]!.trim().toLowerCase();
  const known = MIME_EXT[base];
  if (known) return known;
  const fromPath = filePath ? extname(filePath).slice(1).toLowerCase() : '';
  return /^[a-z0-9]{1,10}$/.test(fromPath) ? fromPath : 'bin';
}

/**
 * Content-addressed evidence store. Files live at
 * `<dataDir>/<workspaceId>/artifacts/<sha256[0:2]>/<sha256>.<ext>`; `Artifact.path` is stored
 * relative to `dataDir`. Identical bytes within a workspace dedupe to the same artifact.
 */
export class ArtifactStore {
  constructor(
    private readonly store: Store,
    /** Root of the data directory (artifact paths are relative to it). */
    readonly dataDir: string,
  ) {}

  /**
   * Stores bytes and registers an `Artifact`. Dedupes per workspace on sha256: if identical bytes
   * were already saved, the FIRST save's artifact (and its metadata — flow, step, title, note,
   * sourceUrl) is returned. Every save, deduped or not, records an `artifact_captures` row with
   * its own metadata (KS-1, design §8.1), so a flow's step order is read from captures.
   */
  save(input: SaveArtifactInput): Artifact {
    return this.capture(input).artifact;
  }

  /** Like `save`, reading the bytes from `filePath`; same dedupe, also captured. */
  saveFromPath(input: SaveArtifactFromPathInput): Artifact {
    return this.captureFromPath(input).artifact;
  }

  /** `save`, returning the capture id and whether the bytes were new (KS-1). */
  capture(input: SaveArtifactInput): CaptureResult {
    const { bytes, ...meta } = input;
    const buf = typeof bytes === 'string' ? Buffer.from(bytes, 'utf8') : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (buf.byteLength > MAX_ARTIFACT_BYTES) throw new ArtifactTooLargeError(buf.byteLength);
    return this.persist(meta, buf, extFor(meta.mime));
  }

  /** `saveFromPath`, returning the capture id and whether the bytes were new (KS-1). */
  captureFromPath(input: SaveArtifactFromPathInput): CaptureResult {
    const { filePath, ...meta } = input;
    const size = statSync(filePath).size;
    if (size > MAX_ARTIFACT_BYTES) throw new ArtifactTooLargeError(size);
    const buf = readFileSync(filePath);
    if (buf.byteLength > MAX_ARTIFACT_BYTES) throw new ArtifactTooLargeError(buf.byteLength);
    return this.persist(meta, buf, extFor(meta.mime, filePath));
  }

  read(id: string): { artifact: Artifact; bytes: Buffer } {
    const artifact = this.store.artifacts.get(id);
    if (!artifact) throw new ArtifactNotFoundError(id);
    const path = join(this.dataDir, artifact.path);
    if (!existsSync(path)) throw new ArtifactFileGoneError(id);
    return { artifact, bytes: readFileSync(path) };
  }

  /**
   * Returns the ids that are not usable as evidence by `workspaceId`: unknown, or owned by a
   * workspace outside its business tree. Artifacts of any workspace in the same tree (same root:
   * ancestors, siblings, cousins, descendants) count as present.
   */
  exists(workspaceId: string, ids: string[]): string[] {
    return ids.filter((id) => {
      const owner = this.store.artifacts.get(id)?.workspaceId;
      return owner === undefined || (owner !== workspaceId && !sameTree(this.store, owner, workspaceId));
    });
  }

  /** Filesystem location of an artifact's file (joined onto `dataDir`). */
  filePath(artifact: Artifact): string {
    return join(this.dataDir, artifact.path);
  }

  /** Whether `taskId` is a task of a private type (own stakeholder research, `PRIVATE_TASK_TYPES`). */
  private isPrivateTask(taskId: string | undefined): boolean {
    const type = taskId ? this.store.tasks.get(taskId)?.type : undefined;
    return type !== undefined && PRIVATE_TASK_TYPES.has(type);
  }

  /** Whether every capture of the artifact so far was made by a private task. */
  private onlyPrivateCaptures(artifactId: string): boolean {
    const caps = knowledgeRepos(this.store).artifactCaptures.list({ artifactId });
    return caps.length > 0 && caps.every((c) => this.isPrivateTask(c.taskId));
  }

  private persist(raw: ArtifactMeta, buf: Buffer, ext: string): CaptureResult {
    if (!SAFE_SEGMENT.test(raw.workspaceId)) {
      throw new Error(`invalid workspaceId '${raw.workspaceId}': only [A-Za-z0-9_-] allowed`);
    }
    const meta = this.sanitize(raw);
    const sha256 = createHash('sha256').update(buf).digest('hex');
    const rel = join(meta.workspaceId, 'artifacts', sha256.slice(0, 2), `${sha256}.${ext}`);
    const abs = join(this.dataDir, rel);
    // KS-7: the file of an existing row may have been pruned (design §14); capturing the same bytes
    // again restores it at the row's own path.
    const existing = this.findBySha(meta.workspaceId, sha256);
    const target = existing ? join(this.dataDir, existing.path) : abs;
    if (!existsSync(target)) {
      mkdirSync(dirname(target), { recursive: true });
      const tmp = `${target}.${randomBytes(6).toString('hex')}.tmp`;
      writeFileSync(tmp, buf);
      try {
        renameSync(tmp, target);
      } catch (e) {
        rmSync(tmp, { force: true });
        throw e;
      }
    }
    const key = urlKey(meta.sourceUrl);
    const privateCapture = this.isPrivateTask(meta.taskId);
    // One transaction (BEGIN IMMEDIATE): the sha lookup, the artifact row and its capture row.
    return this.store.transaction(() => {
      let artifact = this.findBySha(meta.workspaceId, sha256);
      const created = !artifact;
      if (!artifact) {
        if (!existsSync(abs)) throw new Error(`artifact file missing after write: ${rel}`);
        const fresh: Artifact = {
          id: newId('art'),
          workspaceId: meta.workspaceId,
          kind: meta.kind,
          path: rel,
          sha256,
          mime: meta.mime,
          capturedAt: new Date().toISOString(),
        };
        if (meta.sourceUrl !== undefined) fresh.sourceUrl = meta.sourceUrl;
        if (meta.title !== undefined) fresh.title = meta.title;
        if (meta.flow !== undefined) fresh.flow = meta.flow;
        if (meta.step !== undefined) fresh.step = meta.step;
        if (meta.note !== undefined) fresh.note = meta.note;
        if (meta.description !== undefined) fresh.description = meta.description;
        if (key !== undefined) fresh.urlKey = key;
        artifact = this.store.artifacts.insert(fresh);
        this.recordLabelWrites(artifact.id, fresh, meta);
      } else if (!privateCapture && artifact.kind !== 'upload' && this.onlyPrivateCaptures(artifact.id)) {
        // Stakeholder personas: the row was written by private research (own stakeholders) alone; the
        // first other capture's metadata replaces it, so what is served comes from served captures only.
        artifact = this.writeLabels(artifact.id, {
          kind: meta.kind, title: meta.title, sourceUrl: meta.sourceUrl, urlKey: key, flow: meta.flow, step: meta.step, note: meta.note,
          description: meta.description, capturedAt: new Date().toISOString(),
        }, meta);
      } else if (!artifact.description && meta.description && !privateCapture) {
        // A later save fills an empty description but never overwrites one (design §8.1); never from private research.
        artifact = this.writeLabels(artifact.id, { description: meta.description }, meta);
      }
      const captureId = newId('cap');
      knowledgeRepos(this.store).artifactCaptures.insert({
        id: captureId,
        artifactId: artifact.id,
        workspaceId: meta.workspaceId,
        agentRunId: meta.agentRunId,
        taskId: meta.taskId,
        runId: meta.runId,
        sourceUrl: meta.sourceUrl,
        urlKey: key,
        title: meta.title,
        flow: meta.flow,
        step: meta.step,
        note: meta.note,
        description: meta.description,
        entityId: meta.entityId,
        capturedAt: new Date().toISOString(),
      });
      return { artifact, captureId, created };
    });
  }

  /**
   * KS-1 (`describe_artifact`): sets the artifact's description (redacted and fence-stripped like a
   * saved one). The caller enforces who may describe what. Throws `ArtifactNotFoundError`.
   */
  setDescription(id: string, description: string, writer: LabelWriter): Artifact {
    const artifact = this.store.artifacts.get(id);
    if (!artifact) throw new ArtifactNotFoundError(id);
    const clean = this.sanitize({ workspaceId: artifact.workspaceId, kind: artifact.kind, mime: artifact.mime, description }).description;
    if (!clean) return artifact;
    return this.store.transaction(() => this.writeLabels(id, { description: clean }, writer));
  }

  /**
   * The one writer of an existing artifact row's served labels (review signals council round 8, privacy/F10): updates
   * the row and records who wrote each label (`recordLabelWrites`). Run inside a transaction.
   */
  private writeLabels(id: string, patch: Partial<Artifact>, writer: LabelWriter): Artifact {
    const artifact = this.store.artifacts.update(id, patch);
    this.recordLabelWrites(id, patch, writer);
    return artifact;
  }

  /**
   * Records the run and task that wrote each served label of `values` that has a value, with a hash of the value
   * (never the text; migration 37). The export's exclusion and the read path read it (`itemIsExposedOutput`).
   */
  private recordLabelWrites(id: string, values: Partial<Artifact>, writer: LabelWriter): void {
    const now = new Date().toISOString();
    const insert = this.store.db.prepare(
      'INSERT INTO artifact_label_writes (id, artifact_id, field, value_sha256, agent_run_id, task_id, written_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    );
    for (const field of SERVED_LABELS) {
      const value = values[field];
      if (value !== undefined && value !== null) insert.run(newId('alw'), id, field, labelHash(value), writer.agentRunId ?? null, writer.taskId ?? null, now);
    }
  }

  /**
   * KS-1 (design §8.5): identity secrets of the tree are redacted from the free-text labels before
   * they are stored (and so indexed by `artifacts_fts`); fence sequences are removed from the text
   * labels. `sourceUrl` is only redacted (it must stay a URL).
   */
  private sanitize(meta: ArtifactMeta): ArtifactMeta {
    const out: ArtifactMeta = { ...meta };
    const clean = (v: string | undefined) => (v === undefined ? undefined : stripFences(redactServed(this.store, meta.workspaceId, v)));
    for (const f of ['title', 'note', 'flow', 'description'] as const) {
      const v = clean(out[f]);
      if (v === undefined || (f === 'description' && !v.trim())) delete out[f];
      else out[f] = v;
    }
    if (out.sourceUrl !== undefined) out.sourceUrl = redactServed(this.store, meta.workspaceId, out.sourceUrl);
    return out;
  }

  private findBySha(workspaceId: string, sha256: string): Artifact | undefined {
    return this.store.artifacts.list({ workspaceId, sha256 })[0];
  }
}
