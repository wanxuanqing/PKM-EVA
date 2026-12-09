export type IVs = [number, number, number];
export type League = 'GL' | 'UL' | 'ML';
export type BaseStats = { atk: number; def: number; hp: number };
export type Ranking = {
  rank: number;
  score: number;
  moves: { name: string; elite: boolean; legacy: boolean }[];
  source: string;
};
export type Evolution = {
  to: string;
  kind: 'evolution' | 'temporary' | 'form' | 'fusion';
  requirements: string[];
  source: string;
  gender?: 'male' | 'female';
  eventOnly?: boolean;
  random?: boolean;
  highestIV?: 0 | 1 | 2;
  review?: boolean;
};
export type RaidRole = {
  tier: 'strong' | 'budget' | 'unverified';
  types: string[];
  evidence: string;
  source: string;
  reviewed: string;
  moves?: string[];
  moveReview?: { source: string; retrieved: string; reason: string };
  moveSets?: {
    type: string;
    tier: string;
    rank: number;
    offType?: boolean;
    mixedMoves?: boolean;
    conditions?: string[];
    fast: { name: string; limited: boolean; url: string };
    charged: { name: string; limited: boolean; url: string };
    source: string;
    retrieved: string;
  }[];
};
export type Species = {
  id: string;
  dex: number;
  name: string;
  aliases: string[];
  gender?: {
    fixed: 'male' | 'female' | 'genderless' | null;
    allowed?: ('male' | 'female' | 'genderless')[];
    templates?: string[];
    inheritedFrom?: string;
    sharedAppearance: boolean;
    source: string;
  };
  types: string[];
  baseStats: BaseStats | null;
  shadow: boolean;
  temporary: boolean;
  tradable: boolean | null;
  minLevel: number;
  eligible: Record<League, boolean>;
  rankings: Partial<Record<League, Ranking>>;
  evolutions: Evolution[];
  raid: RaidRole[];
  availability: { status: 'unverified' | 'documented'; note: string; source?: string };
  notes: string[];
  csv: {
    status: string;
    uses: string[];
    pvp: { league: League; targetId: string | null; rank: number; ideal: string }[];
    raidTargetId: string | null;
    raidLabel: string;
  } | null;
};
export type Source = {
  id: string;
  name: string;
  url: string;
  retrieved: string;
  commit?: string;
  date?: string;
  license?: string;
  files?: { path: string; sha256: string }[];
};
export type MaxBattleRole = {
  type: string;
  rank: number;
  tier: string;
  damage: number;
  fast: { name: string; limited: boolean; url: string };
  maxMove: { name: string; limited: boolean; url: string };
  source: string;
  retrieved: string;
};
export type MaxSupportRole = {
  role: 'Defender' | 'Healer';
  tier: string;
  fastMoves: { name: string; verified: boolean; limited: boolean; legacy: boolean }[];
  resistances: string[];
  source: string;
  retrieved: string;
  updated: string | null;
  notes: string[];
};
export type MaxBattleEntry = {
  id: string;
  speciesId: string;
  dex: number;
  name: string;
  form: string;
  mode: 'Dynamax' | 'Gigantamax' | 'Special';
  roles: MaxBattleRole[];
  support?: MaxSupportRole[];
  artwork?: { url: string | null; source: string; kind?: string };
};
export type MaxBattleData = {
  retrieved: string;
  benchmark: string;
  byType: { type: string; available: number; selected: number; source: string }[];
  entries: MaxBattleEntry[];
  usefulEntries?: MaxBattleEntry[];
  supportEntries?: MaxBattleEntry[];
};
export type GymDefenseTier = 'SS' | 'S' | 'A';
export type GymDefenseData = {
  source: string;
  reviewed: string;
  tiers: Record<string, GymDefenseTier>;
};
export type ArtworkEntry = {
  id?: number;
  url: string | null;
  kind?: string;
  reason?: string;
  source: string;
};
export type ArtworkData = {
  reviewed: string;
  forms: Record<string, ArtworkEntry>;
};
export type Catalog = {
  maxBattles?: MaxBattleData;
  gymDefense?: GymDefenseData;
  artwork?: ArtworkData;
  movesheet?: {
    json: string;
    csv: string;
    pvp: number;
    pvpChanged: number;
    pvpNew: number;
    raidIncluded: number;
    raidExcluded: number;
    raidFormsWithMoves: number;
    raidFormsMissingMoves: number;
  };
  schema: 1;
  version: string;
  retrieved: string;
  calculatorVersion: string;
  sources: Source[];
  species: Species[];
  cpm: number[];
  counts: { forms: number; dexSpecies: number; additionalTargets: number };
  audit: {
    warnings: string[];
    missingStats: string[];
    missingEvolutionRules: string[];
    rejectedEdges: { from: string; to: string; reason: string }[];
    csvRankChanges: number;
    csvRaidClaims: number;
    unknownRelease: number;
  };
};
export type Settings = {
  maxLevel: number;
  bestBuddy: boolean;
  currentLevel?: number;
  floor: number;
  threshold: number;
  gender: 'unknown' | 'male' | 'female' | 'genderless';
  eventPaths: boolean;
  keepXxl?: boolean;
};
export type CollectionFlags = {
  shiny: boolean;
  costume: boolean;
  rare: boolean;
  sentimental: boolean;
  maxBattle: boolean;
  xxl?: boolean;
  ordinaryExtra: boolean;
  alreadyTraded: boolean;
};
export type Reachable = {
  species: Species;
  path: string[];
  requirements: string[];
  conditional: boolean;
};
export type BattleStats = {
  level: number;
  cp: number;
  atk: number;
  def: number;
  hp: number;
  product: number;
};
export type RankedSpread = BattleStats & { ivs: IVs; rank: number; key: number };
export type Distribution = {
  poolSize: number;
  spreads: RankedSpread[];
  ideals: RankedSpread[];
  bestProduct: number;
};
export type IVResult = {
  stats: BattleStats | null;
  rank: number | null;
  percentile: number | null;
  idealPercent: number | null;
  poolSize: number;
  ideals: RankedSpread[];
  overCap: boolean;
  aboveMax: boolean;
  inPool: boolean;
  currentCP: number | null;
  reason?: string;
};
export type Option = Reachable & {
  key: string;
  role: League | 'Raid' | 'Gym' | 'Max';
  max?: MaxBattleEntry;
  ranking?: Ranking;
  raid?: RaidRole;
  result?: IVResult;
};
