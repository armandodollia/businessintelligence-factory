import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { openStore, type Store } from '../../../src/core/store/db.js';
import { MIGRATIONS } from '../../../src/core/store/migrations.js';

/** Review signals, council round 1 (privacy/F1): migration 34 (index 33). Never asserts the total migration count. */
const M34 = 33;

const opened: Store[] = [];
afterEach(() => {
  for (const s of opened.splice(0)) s.close();
});

/** A database at the version just before migration 34, with two steps of a flow. */
function legacyDb(): string {
  const path = join(mkdtempSync(join(tmpdir(), 'bif-m34-')), 'bif.db');
  const raw = new DatabaseSync(path);
  for (const [i, m] of MIGRATIONS.slice(0, M34).entries()) {
    raw.exec(m);
    raw.exec(`PRAGMA user_version = ${i + 1}`);
  }
  raw.exec(`
    INSERT INTO flow_steps (flow_id, seq, action, observation, expected) VALUES ('flw_1', 1, 'open the page', 'a form', 'a form');
    INSERT INTO flow_steps (flow_id, seq, action, observation) VALUES ('flw_1', 2, 'submit', 'a code is sent');
  `);
  raw.close();
  return path;
}

const one = (s: Store, sql: string) => s.db.prepare(sql).get() as Record<string, unknown> | undefined;

describe('migration 34 (upload provenance of filled expectations)', () => {
  it('adds expected_upload_derived, 0 on existing steps', () => {
    expect(MIGRATIONS[M34]).toMatch(/ALTER TABLE flow_steps ADD COLUMN expected_upload_derived/);
    const s = openStore(legacyDb());
    opened.push(s);
    expect(s.schemaVersion()).toBe(MIGRATIONS.length);
    expect(one(s, `SELECT expected_upload_derived AS d FROM flow_steps WHERE seq = 1`)).toEqual({ d: 0 });
  });

  it('expected_upload_derived is sticky: set once, never reset; the step can still change otherwise', () => {
    const s = openStore(legacyDb());
    opened.push(s);
    expect(() => s.db.exec(`UPDATE flow_steps SET expected_upload_derived = 0 WHERE seq = 2`)).not.toThrow();
    s.db.exec(`UPDATE flow_steps SET expected = 'a code is sent', expected_upload_derived = 1 WHERE seq = 2`);
    expect(() => s.db.exec(`UPDATE flow_steps SET expected_upload_derived = 0 WHERE seq = 2`)).toThrow(/upload_derived is sticky/);
    expect(() => s.db.exec(`UPDATE flow_steps SET expected_upload_derived = NULL WHERE seq = 2`)).toThrow();
    expect(() => s.db.exec(`UPDATE flow_steps SET expected_upload_derived = 1 WHERE seq = 2`)).not.toThrow();
    expect(() => s.db.exec(`UPDATE flow_steps SET mismatch = 'none' WHERE seq = 2`)).not.toThrow();
    expect(one(s, `SELECT expected_upload_derived AS d FROM flow_steps WHERE seq = 2`)).toEqual({ d: 1 });
  });
});
