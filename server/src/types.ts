export interface CardTranslation {
  nameZh: string;
  effectZh: string;
  flavorZh?: string;
  source: 'ai' | 'glossary' | 'manual' | 'tcgtw';
  updatedAt: string;
}

export interface CardEdition {
  uuid: string;
  slug: string;
  imageUrl: string;
  setPrefix: string;
  setName: string;
  collectorNumber: string;
  rarity: number;
  isDefault: boolean;
}

export interface CardData {
  uuid: string;
  slug: string;
  name: string;
  types: string[];
  subtypes: string[];
  classes: string[];
  elements: string[];
  costMemory: number | null;
  costReserve: number | null;
  power: number | null;
  life: number | null;
  level: number | null;
  durability: number | null;
  speed: boolean; // true = Fast, false = Slow
  effect: string | null;
  effectRaw: string | null;
  flavor: string | null;
  imageUrl: string;
  setPrefix: string;
  rarity: number;
  editions: CardEdition[];
  legality?: Record<string, { status?: string; limit?: number } | string> | null;
  translation?: CardTranslation;
  scripted: boolean;
}

export interface DeckEntry {
  slug: string;
  count: number;
}

export interface DeckList {
  id: string;
  name: string;
  author?: string;
  mainDeck: DeckEntry[];
  materialDeck: DeckEntry[];
  isStarter?: boolean;
}

export type Phase =
  | 'WAKE_UP'
  | 'MATERIALIZE'
  | 'RECOLLECTION'
  | 'DRAW'
  | 'MAIN'
  | 'COMBAT_ATTACK'
  | 'COMBAT_DEFEND'
  | 'COMBAT_DAMAGE'
  | 'END';

export type ZoneName =
  | 'mainDeck'
  | 'materialDeck'
  | 'hand'
  | 'memory'
  | 'field'
  | 'graveyard'
  | 'banishment';

export interface CardInstance {
  instanceId: string;
  slug: string;
  name: string;
  nameZh: string;
  types: string[];
  subtypes: string[];
  classes: string[];
  elements: string[];
  costMemory: number | null;
  costReserve: number | null;
  power: number | null;
  life: number | null;
  level: number | null;
  durability: number | null;
  speed: boolean;
  effect: string | null;
  effectZh: string;
  imageUrl: string;
  ownerId: string;
  controllerId: string;
  zone: ZoneName;
  rested: boolean;
  ephemeral?: boolean;
  playableFromBanishment?: boolean;
  ignoreElementalRequirements?: boolean;
  abilityActivationCount?: number;
  returnAtNextEndPhase?: boolean;
  lockedCardName?: string;
  chosenCardName?: string;
  imbued?: boolean;
  activatedFromMemory?: boolean;
  grantedReservable?: boolean;
  grantedSpellshroudUntilTurn?: number;
  grantedStealthUntilTurn?: number;
  grantedTauntUntilTurn?: number;
  grantedImmortalityUntilTurn?: number;
  doubleOnAttackUntilTurn?: number;
  onAttackExtraTriggers?: number;
  distant?: boolean;
  fostered?: boolean;
  damagedSinceLastTurn?: boolean;
  preserved?: boolean;
  prepared?: boolean;
  linkedToInstanceId?: string;
  wasBrewed?: boolean;
  onChargeTriggered?: boolean;
  cascadeCount?: number;
  damage: number;
  preventDamage: number;
  powerMod: number;
  lifeMod: number;
  counters: Record<string, number>;
  lineage: string[]; // Previous champion names for Lineage checks
  lineageCards?: CardInstance[]; // Full snapshots of Champion cards in lineage (Lv.0 -> current)
  lineageElements?: string[];
  scripted: boolean;
}

export interface StackItem {
  id: string;
  sourceInstanceId?: string;
  slug: string;
  name: string;
  nameZh: string;
  controllerId: string;
  kind: 'CARD' | 'MATERIALIZE' | 'ABILITY' | 'TRIGGER' | 'ATTACK';
  targetIds: string[];
  description: string;
  descriptionZh: string;
  cardSnapshot?: CardInstance;
  payload?: Record<string, unknown>;
}

export interface CombatState {
  attackerInstanceId: string;
  targetInstanceId: string;
  weaponInstanceId?: string;
  interceptorInstanceId?: string;
  attackCardInstanceId?: string;
  attackCard?: CardInstance;
  isCleave?: boolean;
  extraDefenderIds?: string[];
  criticalValue?: number;
  resolved: boolean;
}

export interface PlayerState {
  id: string;
  name: string;
  connected: boolean;
  ready: boolean;
  deckId?: string;
  championInstanceId: string | null;
  mainDeck: CardInstance[];
  materialDeck: CardInstance[];
  hand: CardInstance[];
  memory: CardInstance[];
  field: CardInstance[];
  graveyard: CardInstance[];
  banishment: CardInstance[];
  materializedThisTurn: boolean;
  materializeCountThisTurn: number;
  pendingMaterialize: number;
  aeneanProgressionCount?: number;
  playedTypesThisTurn?: string[];
  leveledUpThisTurn?: boolean;
  cannotRecoverUntilTurn?: number;
  agilityThisTurn?: number;
  pendingDeckView?: {
    id: string;
    sourceName: string;
    mode: 'TOP_ONLY' | 'GLIMPSE' | 'CHOOSE_ONE_MEMORY' | 'SELECT_CARDS';
    cards: CardInstance[];
    drawAfter: number;
    maxSelect?: number;
    minSelect?: number;
    slug?: string;
    starcallingEligibleIds?: string[];
    aethercallingEligibleIds?: string[];
    payload?: Record<string, unknown>;
  } | null;
  pendingChoice?: {
    id: string;
    slug: string;
    sourceName: string;
    prompt: string;
    options: Array<{ id: string; label: string }>;
    payload?: Record<string, unknown>;
  } | null;
  pendingChoiceQueue?: Array<{
    id: string;
    slug: string;
    sourceName: string;
    prompt: string;
    options: Array<{ id: string; label: string }>;
    payload?: Record<string, unknown>;
  }>;
  pendingNameCard?: {
    id: string;
    slug: string;
    sourceInstanceId: string;
    sourceName: string;
    prompt: string;
    filterType?: string;
    payload?: Record<string, unknown>;
  } | null;
  angelicChannelingBanished?: CardInstance[];
  lost: boolean;
}

export interface GameLogEntry {
  id: string;
  timestamp: string;
  playerId?: string;
  text: string;
  textZh: string;
}

export interface GameState {
  roomId: string;
  turnNumber: number;
  activePlayerId: string;
  priorityPlayerId: string;
  consecutivePasses: number;
  phase: Phase;
  stack: StackItem[];
  combat: CombatState | null;
  players: Record<string, PlayerState>;
  playerOrder: string[];
  winnerId: string | null;
  diceRoll?: { rolls: Record<string, number>; winnerId: string };
  undoRequest?: { requesterId: string; requesterName: string; kind: 'ACTION' | 'TURN' } | null;
  autoPassPlayerId?: string | null;
  autoPassTurnNumber?: number | null;
  revealedCards?: {
    id: string;
    sourceName: string;
    playerId: string;
    playerName: string;
    cards: CardInstance[];
    noteZh: string;
  } | null;
  namedCardTaxes?: Array<{
    cardName: string;
    extraCost: number;
    expiresOnTurnOfPlayerId?: string;
    banishedCardInstanceId?: string;
    affectedPlayerId?: string;
    sourceName: string;
  }>;
  preventDamageByName?: Array<{
    cardName: string;
    playerId: string;
  }>;
  negatedThisTurn?: boolean;
  botThought?: {
    id: string;
    strategy: string;
    textZh: string;
    timestamp: string;
  } | null;
  logs: GameLogEntry[];
}

export interface RoomSummary {
  id: string;
  name: string;
  hostName: string;
  hasPassword: boolean;
  playerCount: number;
  maxPlayers: number;
  spectatorCount?: number;
  status: 'WAITING' | 'PLAYING' | 'FINISHED';
  createdAt: string;
}
