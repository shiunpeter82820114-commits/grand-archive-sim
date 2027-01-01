export interface CardTranslation {
  nameZh: string;
  effectZh: string;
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
  speed: boolean;
  effect: string | null;
  effectRaw: string | null;
  flavor: string | null;
  imageUrl: string;
  setPrefix: string;
  rarity: number;
  editions?: CardEdition[];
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
  preserved?: boolean;
  prepared?: boolean;
  linkedToInstanceId?: string;
  wasBrewed?: boolean;
  onChargeTriggered?: boolean;
  cascadeCount?: number;
  damage: number;
  preventDamage?: number;
  powerMod: number;
  lifeMod: number;
  counters: Record<string, number>;
  lineage: string[];
  lineageCards?: CardInstance[];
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
}

export interface CombatState {
  attackerInstanceId: string;
  targetInstanceId: string;
  weaponInstanceId?: string;
  interceptorInstanceId?: string;
  extraDefenderIds?: string[];
  resolved: boolean;
}

export interface PlayerState {
  id: string;
  name: string;
  connected: boolean;
  ready: boolean;
  championInstanceId: string | null;
  mainDeck: CardInstance[];
  materialDeck: CardInstance[];
  hand: CardInstance[];
  memory: CardInstance[];
  field: CardInstance[];
  graveyard: CardInstance[];
  banishment: CardInstance[];
  materializedThisTurn: boolean;
  materializeCountThisTurn?: number;
  pendingMaterialize?: number;
  aeneanProgressionCount?: number;
  pendingDeckView?: {
    id: string;
    sourceName: string;
    mode: 'TOP_ONLY' | 'GLIMPSE' | 'CHOOSE_ONE_MEMORY' | 'SELECT_CARDS';
    cards: CardInstance[];
    drawAfter: number;
    maxSelect?: number;
    minSelect?: number;
    slug?: string;
  } | null;
  pendingChoice?: {
    id: string;
    slug: string;
    sourceName: string;
    prompt: string;
    options: Array<{ id: string; label: string }>;
  } | null;
  pendingNameCard?: {
    id: string;
    slug: string;
    sourceInstanceId: string;
    sourceName: string;
    prompt: string;
    filterType?: string;
  } | null;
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

export interface RoomSeatInfo {
  playerId: string;
  name: string;
  ready: boolean;
  deckName: string;
  isBot: boolean;
}

export interface RoomDetail {
  id: string;
  name: string;
  hasPassword: boolean;
  status: 'WAITING' | 'PLAYING' | 'FINISHED';
  seats: RoomSeatInfo[];
}
