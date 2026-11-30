/**
 * Artifact ids in any value. A leaf module (no imports), so the export (`scoring/export.ts`) reads them without pulling
 * in the tool handlers, which the knowledge store imports in turn (council round 10: `mergeEntities` judges names by
 * the export's exclusion).
 */
const ARTIFACT_ID = /\bart_[0-9A-Z]{26}\b/g;

/** Artifact ids mentioned anywhere in `value` (JSON-serialized). */
export function artifactIdsIn(value: unknown): string[] {
  if (value === undefined) return [];
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return [...new Set(text.match(ARTIFACT_ID) ?? [])];
}
