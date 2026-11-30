import { MUTATORS, PLANT_ITEM_TYPES, type BifConfig, type Mutator, type PlantItemType } from '../../config/schema.js';

/** Effective `config.plants` (design 2026-11-26-review-signals-design.md §3.5). */
export type PlantSettings = { enabled: boolean; runsPerWeek: number; maxCostUsdPerWeek: number; itemTypes: PlantItemType[]; mutators: Mutator[] };

/** Defaults of §3.5 (owner ruling: on by default, 4 runs and $1 per business tree per week). */
export const PLANT_DEFAULTS = { enabled: true, runsPerWeek: 4, maxCostUsdPerWeek: 1 } as const;
/** Most plants one on-demand request may start (§3.5). */
export const MAX_PLANTS_PER_REQUEST = 10;

/** `config.plants` with the defaults applied. */
export function plantSettings(config: Pick<BifConfig, 'plants'>): PlantSettings {
  const p = config.plants ?? {};
  return {
    enabled: p.enabled ?? PLANT_DEFAULTS.enabled,
    runsPerWeek: p.runsPerWeek ?? PLANT_DEFAULTS.runsPerWeek,
    maxCostUsdPerWeek: p.maxCostUsdPerWeek ?? PLANT_DEFAULTS.maxCostUsdPerWeek,
    itemTypes: [...(p.itemTypes ?? PLANT_ITEM_TYPES)],
    mutators: [...(p.mutators ?? MUTATORS)],
  };
}
