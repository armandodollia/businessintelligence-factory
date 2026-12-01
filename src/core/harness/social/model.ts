/**
 * Model choice for social runs: only a provider whose adapter locks a run down to the `social` server
 * (`CliAdapter.ownerSession`: Claude) reads through the owner's session. A social task proposed or re-created on
 * another provider is moved to one that can.
 */
import type { BifConfig } from '../../config/schema.js';
import type { ModelRef } from '../../types.js';
import { getAdapter } from '../adapters/index.js';
import { modelFor } from '../offline.js';

/** The model for a social task: `preferred` when its provider can take social runs, else the first allowed model of one that can. */
export function socialModel(config: Pick<BifConfig, 'providers'>, preferred: ModelRef): ModelRef | undefined {
  return modelFor(config, preferred, (provider) => config.providers[provider].enabled && getAdapter(provider).ownerSession);
}
