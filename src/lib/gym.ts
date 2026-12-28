import type { GymDefenseData, GymDefenseTier, Species } from '../types';

export const defaultGymSource =
  'https://github.com/mgrann03/pokemon-resources/blob/main/pogo_pkm.min.json';
export function gymMeta(gymDefense?: GymDefenseData) {
  return {
    source: gymDefense?.source ?? defaultGymSource,
    reviewed: gymDefense?.reviewed ?? '',
    tiers: gymDefense?.tiers ?? {},
  };
}
// Exact regular-form allowlist: never inherit ratings for Shadows or temporary forms.
export function gymTier(species: Species, gymDefense?: GymDefenseData): GymDefenseTier | undefined {
  return species.shadow || species.temporary ? undefined : gymDefense?.tiers[species.id];
}
