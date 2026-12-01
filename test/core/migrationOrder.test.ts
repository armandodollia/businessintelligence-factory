/**
 * Learning-loop wave 2 integration: the migration array ends with KS-0 (18), WP-E (19), WP-F (20),
 * two-pass OCR (21), flow records (22), the flow ranking step for existing schedules (23), persona
 * learning (24), stakeholder personas (25), the stakeholders step for existing schedules (26),
 * stakeholder persona learning (27), stakeholder positions (28), the review council's member-run tags
 * (29), the persona panel's earlier rounds and baselines (30), planted defects (31), evidence-changed
 * flags (32), the expectations on flow steps (33), their upload provenance (34), internal runs (35), what a task's save overwrote (36), who wrote an artifact's labels (37), the planted field's hash (38), a confirming walk's provisional confirmations (39), the names references were written with (40), when a task became verified (41) the order of verifications (42) the provisional fills per walk (43) who wrote a step's expected text (44) who wrote what a flag's chain served (45) the references that attested an earlier name (46), where a task's last requeue cut its Decisions (47), the opaque name references (48), every requeue that abandoned an attempt (49), the saves held for a resumed review (50), the served pieces of a read (51), the chunk versions (52) and social browsing (53), in that order.
 * Positions are counted from the end, so no total is hard-coded.
 */
import { describe, expect, it } from 'vitest';
import { openStore } from '../../src/core/store/db.js';
import { MIGRATIONS } from '../../src/core/store/migrations.js';

describe('migration order after wave 2', () => {
  it('ends with KS-0, then WP-E (lessons), then WP-F (audits and experiments), then OCR, then flows, then the schedules update, then persona learning, then stakeholders, their schedules update, their learning and their positions, then the review council, then the persona panel, then planted defects, evidence-changed flags, the expectations on flow steps, their upload provenance, internal runs, the resave snapshots, the label writes, the planted field hash, the provisional flow confirmations, the attested reference names, the verification order, the verification ticks, the per-walk fills, the expected-text writers, the flag served writers, the alias attestations, the requeue cut, the name references, the requeues, the resave holds, the served pieces, the chunk versions and social browsing', () => {
    const [ks0, wpE, wpF, ocr, flows, schedules, personaLearning, stakeholders, stakeholderSchedules, stakeholderLearning, stakeholderPositions, council, personaPanel, plants, evidenceFlags, expectations, expectationUploads, internalRuns, resaves, labelWrites, plantField, flowConfirms, referenceNames, verifiedSeq, verifiedTick, walkFills, expectedWriters, servedWriters, aliasAttestations, requeuedSeq, nameRefs, requeues, resaveHolds, servedPieces, chunkVersions, social] =
      MIGRATIONS.slice(-36);
    expect(ks0).toMatch(/upload_derived/);
    expect(wpE).toMatch(/CREATE TABLE lesson_rules/);
    expect(wpF).toMatch(/CREATE TABLE reviewer_audits/);
    expect(ocr).toMatch(/CREATE TABLE ocr_runs/);
    expect(flows).toMatch(/CREATE TABLE flow_types/);
    expect(schedules).toMatch(/UPDATE schedules SET phases/);
    expect(personaLearning).toMatch(/CREATE TABLE persona_adjustments/);
    expect(stakeholders).toMatch(/CREATE TABLE stakeholder_statements/);
    expect(stakeholderSchedules).toMatch(/UPDATE schedules SET phases[\s\S]*'stakeholders'/);
    expect(stakeholderLearning).toMatch(/ALTER TABLE persona_learning_runs ADD COLUMN shown_statement_ids/);
    expect(stakeholderPositions).toMatch(/CREATE TABLE stakeholder_positions/);
    expect(council).toMatch(/ALTER TABLE agent_runs ADD COLUMN council_round_id/);
    expect(personaPanel).toMatch(/CREATE TABLE persona_panel_reads/);
    expect(plants).toMatch(/CREATE TABLE planted_defects[\s\S]*CREATE TABLE plant_reviews/);
    expect(evidenceFlags).toMatch(/CREATE TABLE evidence_flags[\s\S]*ALTER TABLE research_runs ADD COLUMN seeded_by/);
    expect(expectations).toMatch(/ALTER TABLE flow_steps ADD COLUMN expected TEXT[\s\S]*expectation TEXT[\s\S]*mismatch TEXT/);
    expect(expectationUploads).toMatch(/ALTER TABLE flow_steps ADD COLUMN expected_upload_derived/);
    expect(internalRuns).toMatch(/ALTER TABLE agent_runs ADD COLUMN internal INTEGER NOT NULL DEFAULT 0/);
    expect(resaves).toMatch(/CREATE TABLE resave_snapshots/);
    expect(labelWrites).toMatch(/CREATE TABLE artifact_label_writes/);
    expect(plantField).toMatch(/ALTER TABLE planted_defects ADD COLUMN field_sha256/);
    expect(flowConfirms).toMatch(/CREATE TABLE flow_task_confirms/);
    expect(referenceNames).toMatch(/CREATE TABLE entity_reference_names/);
    expect(verifiedSeq).toMatch(/ALTER TABLE tasks ADD COLUMN verified_seq[\s\S]*CREATE TRIGGER tasks_verified_seq_update/);
    expect(verifiedTick).toMatch(/ALTER TABLE tasks ADD COLUMN verified_tick[\s\S]*CREATE UNIQUE INDEX tasks_verified_tick/);
    expect(walkFills).toMatch(/CREATE TABLE flow_task_fills[\s\S]*DROP COLUMN filled_seqs/);
    expect(expectedWriters).toMatch(/ADD COLUMN expected_run_id[\s\S]*ADD COLUMN expected_task_id/);
    expect(servedWriters).toMatch(/CREATE TABLE evidence_flag_served_writers/);
    expect(aliasAttestations).toMatch(/CREATE TABLE entity_alias_attestations/);
    expect(requeuedSeq).toMatch(/ADD COLUMN requeued_seq[\s\S]*CREATE TRIGGER tasks_requeued_seq/);
    expect(nameRefs).toMatch(/CREATE TABLE entity_name_refs/);
    expect(requeues).toMatch(/CREATE TABLE task_requeues[\s\S]*DROP COLUMN requeued_seq[\s\S]*CREATE TRIGGER tasks_requeued/);
    expect(resaveHolds).toMatch(/CREATE TABLE resave_holds/);
    expect(servedPieces).toMatch(/ALTER TABLE artifact_label_writes ADD COLUMN id[\s\S]*CREATE TABLE retrieval_pieces/);
    expect(chunkVersions).toMatch(/CREATE TABLE chunk_versions[\s\S]*AFTER INSERT ON chunks[\s\S]*AFTER DELETE ON chunks[\s\S]*AFTER UPDATE ON chunks/);
    expect(social).toMatch(/ALTER TABLE tasks ADD COLUMN needs_social[\s\S]*ALTER TABLE agent_runs ADD COLUMN owner_session/);
    expect(MIGRATIONS.filter((m) => /CREATE TABLE lesson_rules|CREATE TABLE reviewer_audits/.test(m))).toHaveLength(2);
    const store = openStore(':memory:');
    try {
      expect(store.schemaVersion()).toBe(MIGRATIONS.length);
    } finally {
      store.close();
    }
  });
});
