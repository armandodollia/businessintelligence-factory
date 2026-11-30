import type { Identity } from '../types.js';
import { CLOSE_BRACKETS, INVISIBLE_CLASS, INVISIBLE_TAG, OPEN_BRACKETS } from './fenceChars.js';

export const REDACTED = '[redacted]';

/** Anything that can list a workspace's identities (the store or its repos). */
export type IdentitySource = { identities: { list(filter: { workspaceId: string }): Identity[] } };

/** Any run of characters a fence strip removes (`fenceChars.ts`): what may sit between a secret's characters. */
const GAP = `(?:[${INVISIBLE_CLASS}${OPEN_BRACKETS}${CLOSE_BRACKETS}]|${INVISIBLE_TAG})*`;

/**
 * A secret as a pattern that also matches it with fence characters interleaved (council round 10, privacy/F15): a
 * fence strip after the redaction would otherwise put `hun<<<ter2` back together as `hunter2`.
 */
const secretPattern = (secret: string): RegExp => new RegExp(secret.split('').map((c) => c.replace(/[.*+?^${}()|[\]\\/-]/g, '\\$&')).join(GAP), 'g');

/**
 * Replaces every identity secret (site and inbox passwords) of the workspace found anywhere in `value`, also where
 * invisible characters or angle brackets are interleaved in it, so no fence strip after this can rebuild one.
 */
export function redactSecrets<T>(source: IdentitySource, workspaceId: string, value: T): T {
  const secrets = source.identities
    .list({ workspaceId })
    .flatMap((i) => [i.password, i.emailPassword])
    .filter((s): s is string => typeof s === 'string' && s.length >= 4);
  if (!secrets.length) return value;
  const patterns = secrets.map(secretPattern);
  const walk = (v: unknown): unknown => {
    if (typeof v === 'string') return patterns.reduce((acc, p) => acc.replace(p, REDACTED), v);
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    return v;
  };
  return walk(value) as T;
}
