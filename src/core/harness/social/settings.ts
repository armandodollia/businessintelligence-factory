import { SOCIAL_DEFAULTS, type BifConfig } from '../../config/schema.js';

/** Effective `browser.social` with its defaults applied. */
export type SocialSettings = {
  enabled: boolean;
  sites: readonly string[];
  minActionDelayMs: number;
  maxActionDelayMs: number;
  maxPagesPerMinute: number;
  maxRuns: number;
};

type SocialCfg = { browser: Pick<BifConfig['browser'], 'social'> };

/** `browser.social` with the defaults of `SOCIAL_DEFAULTS` (config/schema.ts) applied. */
export function socialSettings(config: SocialCfg): SocialSettings {
  const s = config.browser.social ?? {};
  return {
    enabled: s.enabled ?? SOCIAL_DEFAULTS.enabled,
    sites: s.sites ?? SOCIAL_DEFAULTS.sites,
    minActionDelayMs: s.minActionDelayMs ?? SOCIAL_DEFAULTS.minActionDelayMs,
    maxActionDelayMs: s.maxActionDelayMs ?? SOCIAL_DEFAULTS.maxActionDelayMs,
    maxPagesPerMinute: s.maxPagesPerMinute ?? SOCIAL_DEFAULTS.maxPagesPerMinute,
    maxRuns: s.maxRuns ?? SOCIAL_DEFAULTS.maxRuns,
  };
}
