import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { v4 as uuid } from 'uuid';
import type {
  CardData,
  CardInstance,
  DeckList,
  GameState,
  Phase,
  PlayerState,
  StackItem,
  ZoneName,
} from '../types.js';
import {
  calculateEffectiveCost,
  checkLineBonusConditions,
  getActivatedAbilities,
  getActivatedAbility,
  getBrewRequirements,
  getCardDataFromCache,
  getEphemerateCost,
  getKindleLimit,
  getLinkedBuffs,
  getLinkRequirement,
  getMultistrikeCount,
  getOnChargeSpec,
  getStarcallingCost,
  getTargetRequirement,
  hasAethercalling,
  hasEffectiveOmnishroud,
  hasEffectiveReservable,
  hasEffectiveSpellshroud,
  hasEffectiveStealth,
  hasEnabledElements,
  hasKeyword,
  hasLinkShield,
  matchesClassBonus,
  resolveAutomaticEffect,
  resolveCascadeBlock,
  resolveEffectClause,
  type EffectContext,
} from './effectRegistry.js';
import { translator } from '../services/translator.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.resolve(__dirname, '../../data');
interface TransformBackFace {
  slug: string;
  name: string;
  nameZh?: string;
  types: string[];
  subtypes: string[];
  classes: string[];
  elements: string[];
  power: number | null;
  life: number | null;
  level: number | null;
  durability: number | null;
  effect: string | null;
  effectZh: string | null;
  imageUrl: string;
}
let cachedTransformMap: Record<string, TransformBackFace> | null = null;
function getTransformBackFace(slug: string): TransformBackFace | null {
  if (!cachedTransformMap) {
    cachedTransformMap = {};
    try {
      const p = path.join(DATA_DIR, 'transform-cards.json');
      if (fs.existsSync(p)) {
        cachedTransformMap = JSON.parse(fs.readFileSync(p, 'utf8')) as Record<string, TransformBackFace>;
      }
    } catch {
      cachedTransformMap = {};
    }
  }
  return cachedTransformMap[slug] ?? null;
}

function shuffle<T>(arr: T[]): T[] {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function getHighestRarityImageUrl(card: CardData): string {
  const editions = (card.editions ?? []).filter((e) => {
    if (!e.imageUrl) return false;
    // Exclude SP2 DIY blank-art Spirit templates
    if (/^SP2$/i.test(e.setPrefix || '') && /^spirit-of-/i.test(card.slug)) return false;
    return true;
  });
  if (editions.length === 0) return card.imageUrl;
  const sorted = [...editions].sort((a, b) => {
    if ((b.rarity ?? 0) !== (a.rarity ?? 0)) return (b.rarity ?? 0) - (a.rarity ?? 0);
    // Prefer non-default / alt-art / newer collector editions on rarity tie
    return (a.isDefault ? 1 : 0) - (b.isDefault ? 1 : 0);
  });
  return sorted[0]?.imageUrl || card.imageUrl;
}

function createInstance(
  card: CardData,
  ownerId: string,
  zone: ZoneName,
  useHighestRarity = false
): CardInstance {
  return {
    instanceId: uuid(),
    slug: card.slug,
    name: card.name,
    nameZh: card.translation?.nameZh ?? card.name,
    types: [...card.types],
    subtypes: [...card.subtypes],
    classes: [...card.classes],
    elements: [...card.elements],
    costMemory: card.costMemory,
    costReserve: card.costReserve,
    power: card.power,
    life: card.life,
    level: card.level,
    durability: card.durability,
    speed: card.speed,
    effect: card.effectRaw ?? card.effect,
    effectZh: card.translation?.effectZh ?? card.effectRaw ?? card.effect ?? '（無效果）',
    imageUrl: useHighestRarity ? getHighestRarityImageUrl(card) : card.imageUrl,
    ownerId,
    controllerId: ownerId,
    zone,
    rested: false,
    damage: 0,
    preventDamage: 0,
    powerMod: 0,
    lifeMod: 0,
    counters: {},
    lineage: [],
    scripted: card.scripted,
  };
}

export class GameEngine {
  static createInitialState(
    roomId: string,
    playersInput: Array<{ id: string; name: string; deck: DeckList }>,
    cardLookup: (slug: string) => CardData | undefined
  ): GameState {
    const players: Record<string, PlayerState> = {};
    const playerOrder = playersInput.map((p) => p.id);

    for (const pInput of playersInput) {
      const useHighArt = Boolean(pInput.deck.isStarter);
      const mainDeck: CardInstance[] = [];
      for (const entry of pInput.deck.mainDeck) {
        const card = cardLookup(entry.slug);
        if (!card) continue;
        for (let i = 0; i < entry.count; i++) {
          mainDeck.push(createInstance(card, pInput.id, 'mainDeck', useHighArt));
        }
      }

      const materialDeck: CardInstance[] = [];
      for (const entry of pInput.deck.materialDeck) {
        const card = cardLookup(entry.slug);
        if (!card) continue;
        for (let i = 0; i < entry.count; i++) {
          materialDeck.push(createInstance(card, pInput.id, 'materialDeck', useHighArt));
        }
      }

      const shuffledMain = shuffle(mainDeck);

      // Find Level 0 Champion in Material Deck and put on Field at game start
      const lv0Index = materialDeck.findIndex(
        (c) => c.types.includes('CHAMPION') && (c.level === 0 || c.level === null)
      );
      const field: CardInstance[] = [];
      let championInstanceId: string | null = null;
      if (lv0Index >= 0) {
        const [champ] = materialDeck.splice(lv0Index, 1);
        champ.zone = 'field';
        champ.lineage = [champ.name];
        champ.lineageElements = [...champ.elements];
        champ.lineageCards = [{ ...champ, lineageCards: undefined }];
        field.push(champ);
        championInstanceId = champ.instanceId;
      }

      // Opening hand: Official Lv.0 Spirit On Enter (Serene Spirits: Glimpse 6, Draw 6; Standard Spirits: Draw 7)
      const lv0Champ = field.find((c) => c.instanceId === championInstanceId);
      const isSereneOpening = Boolean(
        lv0Champ && /Glimpse 6\.\s*Draw six cards/i.test((lv0Champ.effect ?? '').replace(/\*\*/g, ''))
      );
      const hand = isSereneOpening
        ? []
        : shuffledMain.splice(0, 7).map((c) => ({ ...c, zone: 'hand' as ZoneName }));
      const openingGlimpseCards = isSereneOpening
        ? shuffledMain.splice(0, Math.min(6, shuffledMain.length))
        : [];

      const hasLookingGlass = materialDeck.some((c) => c.slug === 'the-looking-glass');

      players[pInput.id] = {
        id: pInput.id,
        name: pInput.name,
        connected: true,
        ready: true,
        deckId: pInput.deck.id,
        championInstanceId,
        mainDeck: shuffledMain,
        materialDeck,
        hand,
        memory: [],
        field,
        graveyard: [],
        banishment: [],
        materializedThisTurn: false,
        materializeCountThisTurn: 0,
        pendingMaterialize: 0,
        aeneanProgressionCount: 0,
        pendingDeckView: isSereneOpening
          ? {
              id: uuid(),
              sourceName: `${lv0Champ?.nameZh || lv0Champ?.name}（開局 Glimpse 6 並抽 6 張）`,
              mode: 'GLIMPSE',
              cards: openingGlimpseCards,
              drawAfter: 6,
            }
          : null,
        pendingChoice: hasLookingGlass
          ? {
              id: uuid(),
              slug: 'the-looking-glass-start',
              sourceName: 'The Looking Glass',
              prompt: '你的起始物質牌組中有 The Looking Glass，是否在遊戲開始時直接放到場上？',
              options: [
                { id: 'yes', label: '是，開局放到場上' },
                { id: 'no', label: '否，留在物質牌組' },
              ],
            }
          : null,
        lost: false,
      };
    }

    // Roll 2d6 per player to determine first player (re-roll ties)
    const rolls: Record<string, number> = {};
    let firstPlayer = playerOrder[0];
    if (playerOrder.length === 2) {
      let r0 = 0;
      let r1 = 0;
      while (r0 === r1) {
        r0 = Math.floor(Math.random() * 6) + 1 + (Math.floor(Math.random() * 6) + 1);
        r1 = Math.floor(Math.random() * 6) + 1 + (Math.floor(Math.random() * 6) + 1);
      }
      rolls[playerOrder[0]] = r0;
      rolls[playerOrder[1]] = r1;
      if (r1 > r0) {
        firstPlayer = playerOrder[1];
        playerOrder.reverse();
      }
    } else if (playerOrder.length === 1) {
      rolls[playerOrder[0]] = 12;
    }

    const state: GameState = {
      roomId,
      turnNumber: 1,
      activePlayerId: firstPlayer,
      priorityPlayerId: firstPlayer,
      consecutivePasses: 0,
      phase: 'MAIN', // Official GA Rule: Turn 1 (first player) skips Wake Up, Materialize, Recollection, and Draw
      stack: [],
      combat: null,
      players,
      playerOrder,
      winnerId: null,
      diceRoll: { rolls, winnerId: firstPlayer },
      logs: [],
    };

    const rollSummary = playerOrder
      .map((pid) => `${players[pid].name} 擲出 ${rolls[pid]} 點`)
      .join(' vs ');
    this.addLog(
      state,
      `Dice Roll: ${rollSummary}. ${players[firstPlayer].name} goes first! (Turn 1 skips Wake Up, Materialize, Recollection, Draw & cannot attack.)`,
      `🎲 擲骰決定先攻：${rollSummary} → 由 ${players[firstPlayer].name} 先攻！（第 1 回合跳過甦醒/物質化/回憶/抽牌階段且不可攻擊）`
    );

    return state;
  }

  static addLog(state: GameState, text: string, textZh: string, playerId?: string): void {
    state.logs.unshift({
      id: uuid(),
      timestamp: new Date().toISOString(),
      playerId,
      text,
      textZh,
    });
    if (state.logs.length > 150) {
      state.logs.length = 150;
    }
  }

  static findCardAnywhere(
    state: GameState,
    instanceId: string
  ): { player: PlayerState; zone: ZoneName; index: number; card: CardInstance } | null {
    const zones: ZoneName[] = [
      'hand',
      'memory',
      'field',
      'graveyard',
      'banishment',
      'mainDeck',
      'materialDeck',
    ];
    for (const pid of state.playerOrder) {
      const player = state.players[pid];
      for (const zone of zones) {
        const idx = player[zone].findIndex((c) => c.instanceId === instanceId);
        if (idx >= 0) {
          return { player, zone, index: idx, card: player[zone][idx] };
        }
      }
    }
    return null;
  }

  static drawCards(state: GameState, playerId: string, count: number): void {
    const player = state.players[playerId];
    if (!player) return;
    for (let i = 0; i < count; i++) {
      const top = player.mainDeck.shift();
      if (!top) {
        this.addLog(
          state,
          `${player.name} attempted to draw from an empty Main Deck!`,
          `${player.name} 嘗試抽牌，但主牌庫已空！`,
          playerId
        );
        return;
      }
      top.zone = 'hand';
      player.hand.push(top);
    }
  }

  static drawIntoMemory(state: GameState, playerId: string, count: number): void {
    const player = state.players[playerId];
    if (!player) return;
    for (let i = 0; i < count; i++) {
      const top = player.mainDeck.shift();
      if (!top) return;
      top.zone = 'memory';
      player.memory.push(top);
    }
  }

  static addPreventDamage(state: GameState, targetInstanceId: string, amount: number): void {
    const found = this.findCardAnywhere(state, targetInstanceId);
    if (!found || found.zone !== 'field') return;
    found.card.preventDamage += amount;
    this.addLog(
      state,
      `${found.card.name} prevents the next ${amount} damage this turn.`,
      `${found.card.nameZh} 本回合將防止下 ${amount} 點傷害。`,
      found.player.id
    );
  }

  static grantMaterialize(state: GameState, playerId: string, count: number): void {
    const player = state.players[playerId];
    if (!player) return;
    player.pendingMaterialize += count;
    this.addLog(
      state,
      `${player.name} may materialize a card from their Material Deck.`,
      `${player.name} 可以從物質牌組物質化 1 張牌（請點擊「物質牌庫」進行物質化）。`,
      playerId
    );
  }

  static banishFromMemory(state: GameState, playerId: string, indices: number[]): CardInstance[] {
    const player = state.players[playerId];
    if (!player || indices.length === 0) return [];
    const sorted = [...new Set(indices)].sort((a, b) => b - a);
    const banished: CardInstance[] = [];
    for (const idx of sorted) {
      if (idx >= 0 && idx < player.memory.length) {
        const [chosen] = player.memory.splice(idx, 1);
        chosen.zone = 'banishment';
        player.banishment.push(chosen);
        banished.push(chosen);
      }
    }
    if (banished.length > 0) {
      const hasAzurite = player.field.some((c) => c.slug === 'fabled-azurite-fatestone');
      if (hasAzurite) {
        const champ = player.field.find((c) => c.instanceId === player.championInstanceId);
        if (champ && /Guo Jia/i.test(champ.name)) {
          champ.counters['quest'] = (champ.counters['quest'] ?? 0) + banished.length;
          this.addLog(
            state,
            `Fabled Azurite Fatestone: put ${banished.length} quest counter(s) on ${champ.name}.`,
            `Fabled Azurite Fatestone 觸發：因從記憶區放逐牌，在 ${champ.nameZh} 身上放置了 ${banished.length} 個 quest 指示物！`,
            playerId
          );
        }
      }
    }
    return banished;
  }

  static openChoice(
    state: GameState,
    playerId: string,
    slug: string,
    sourceName: string,
    prompt: string,
    options: Array<{ id: string; label: string }>,
    payload?: Record<string, unknown>
  ): void {
    const player = state.players[playerId];
    if (!player) return;
    const choiceObj = {
      id: uuid(),
      slug,
      sourceName,
      prompt,
      options,
      payload,
    };
    // Queue multiple sequential choices (e.g. Seiryuu's Command triggering On Attack twice on Firebird Trailblazer / Red Hare / Seiryuu + linked effects) so later triggers NEVER overwrite earlier ones!
    if (player.pendingChoice) {
      if (!player.pendingChoiceQueue) player.pendingChoiceQueue = [];
      player.pendingChoiceQueue.push(choiceObj);
    } else {
      player.pendingChoice = choiceObj;
    }
  }

  static openNameCard(
    state: GameState,
    playerId: string,
    slug: string,
    sourceInstanceId: string,
    sourceName: string,
    prompt: string,
    filterType?: string,
    payload?: Record<string, unknown>
  ): void {
    const player = state.players[playerId];
    if (!player) return;
    player.pendingNameCard = {
      id: uuid(),
      slug,
      sourceInstanceId,
      sourceName,
      prompt,
      filterType,
      payload,
    };
    this.addLog(
      state,
      `${player.name} is choosing a card name for ${sourceName}.`,
      `${player.name} 正在為 ${sourceName} 宣告一個牌名...`,
      playerId
    );
  }

  static resolveNameCard(
    state: GameState,
    playerId: string,
    cardName: string
  ): { ok: boolean; error?: string } {
    const player = state.players[playerId];
    if (!player || !player.pendingNameCard) {
      return { ok: false, error: '目前沒有待宣告牌名的效果。' };
    }
    const trimmed = cardName.trim();
    if (!trimmed) {
      return { ok: false, error: '請輸入或選擇一個有效的卡牌名稱！' };
    }
    const { slug, sourceInstanceId, sourceName } = player.pendingNameCard;
    player.pendingNameCard = null;

    if (slug === 'jianyu-fates-premonition' || slug === 'stifling-gyre') {
      const src =
        player.field.find((c) => c.instanceId === sourceInstanceId) ??
        player.field.find((c) => c.slug === slug && !c.chosenCardName);
      if (src) {
        src.chosenCardName = trimmed;
      }
      if (slug === 'jianyu-fates-premonition') {
        const phanCnt = player.field.filter((c) => c.types.includes('PHANTASIA')).length;
        this.addLog(
          state,
          `${sourceName}: named "${trimmed}" (cards with that name cost ${2 + phanCnt} more to activate).`,
          `${sourceName} 已宣告牌名「${trimmed}」！（目前所有同名牌啟動費用 +${2 + phanCnt}，隨幻象數量動態調整）`,
          playerId
        );
      } else {
        this.addLog(
          state,
          `${sourceName}: named ally "${trimmed}" (On Enter triggers negated unless controller pays 4).`,
          `${sourceName} 已宣告盟友牌名「${trimmed}」！（其進場觸發除非支付 (4) 否則無效）`,
          playerId
        );
      }
      return { ok: true };
    }

    if (slug === 'kingdoms-divide') {
      state.namedCardTaxes = [
        ...(state.namedCardTaxes ?? []),
        {
          cardName: trimmed,
          extraCost: 2,
          expiresOnTurnOfPlayerId: playerId,
          sourceName,
        },
      ];
      this.addLog(
        state,
        `${sourceName}: named "${trimmed}" (costs 2 more to activate until your next turn).`,
        `${sourceName} 已宣告牌名「${trimmed}」！（直到你下個回合開始，同名牌費用 +2）`,
        playerId
      );
      return { ok: true };
    }

    if (slug === 'crimson-prescience') {
      state.preventDamageByName = [
        ...(state.preventDamageByName ?? []),
        { cardName: trimmed, playerId },
      ];
      this.addLog(
        state,
        `${sourceName}: named "${trimmed}" (damage from sources with that name prevented until end of turn).`,
        `${sourceName} 已宣告牌名「${trimmed}」！（本回合防止來自「${trimmed}」對英雄的所有傷害）`,
        playerId
      );
      return { ok: true };
    }

    this.addLog(
      state,
      `${sourceName}: named "${trimmed}".`,
      `${sourceName} 已宣告牌名「${trimmed}」。`,
      playerId
    );
    return { ok: true };
  }

  static revealCardsToAll(
    state: GameState,
    playerId: string,
    sourceName: string,
    cards: CardInstance[],
    noteZh: string
  ): void {
    const player = state.players[playerId];
    if (!player) return;
    const snapshots = cards.map((c) => ({ ...c, lineageCards: undefined }));
    state.revealedCards = {
      id: uuid(),
      sourceName,
      playerId,
      playerName: player.name,
      cards: snapshots,
      noteZh,
    };
    const names = snapshots.map((c) => `${c.nameZh || c.name}(R:${c.costReserve ?? '-'})`).join('、');
    this.addLog(
      state,
      `[REVEAL] ${player.name} revealed ${snapshots.length} card(s) via ${sourceName}: ${snapshots.map((c) => c.name).join(', ')}`,
      `👁️【公開展示】${player.name} 因 ${sourceName} 向雙方展示 ${snapshots.length} 張牌：${names || '（無）'} — ${noteZh}`,
      playerId
    );
  }

  static triggerOnNegated(state: GameState, casterId: string, targetControllerId: string): void {
    state.negatedThisTurn = true;
    const caster = state.players[casterId];
    if (!caster) return;
    if (casterId !== targetControllerId) {
      for (const f of caster.field) {
        if (f.slug === 'moonveil-android' && matchesClassBonus(caster, f)) {
          f.counters['buff'] = (f.counters['buff'] ?? 0) + 2;
          this.buffUnit(state, f.instanceId, 2, 2);
          this.addLog(
            state,
            'Moonveil Android [Class Bonus]: negated opposing activation -> +2 buff counters!',
            'Moonveil Android【職業加成】：反擊對手卡牌，獲得 2 個 buff 指示物！',
            casterId
          );
        }
      }
    }
    for (const f of caster.field) {
      if (f.slug === 'the-constellatory-spire' && !f.rested) {
        this.openChoice(
          state,
          casterId,
          'constellatory-spire-trigger',
          'The Constellatory Spire',
          '你剛剛反擊了一張牌！是否橫置 The Constellatory Spire 對對手勇者造成 2 點傷害？',
          [
            { id: 'yes', label: '是，橫置並造成 2 點傷害' },
            { id: 'no', label: '否，保持甦醒' },
          ],
          { sourceInstanceId: f.instanceId }
        );
      }
    }
  }

  static triggerOnObjectEntered(state: GameState, controllerId: string, enteredCard: CardInstance): void {
    for (const pid of state.playerOrder) {
      const pl = state.players[pid];
      if (!pl) continue;
      for (const f of [...pl.field]) {
        if (f.instanceId === enteredCard.instanceId && f.slug !== 'meadowbloom-dryad') continue;

        // Charon, Limbus Operator: "Whenever a Fractal object enters the field under your control, trigger each of CARDNAME's on enter abilities."
        if (
          f.slug === 'charon-limbus-operator' &&
          pid === controllerId &&
          enteredCard.instanceId !== f.instanceId &&
          (enteredCard.subtypes.includes('FRACTAL') || /fractal/i.test(enteredCard.name))
        ) {
          const dummyItem: StackItem = {
            id: uuid(),
            sourceInstanceId: f.instanceId,
            slug: f.slug,
            name: `${f.name} (On Enter Re-trigger)`,
            nameZh: `${f.nameZh}（Fractal 進場再次觸發）`,
            controllerId: pid,
            kind: 'TRIGGER',
            targetIds: [],
            description: 'Charon re-triggers On Enter (Cascade)',
            descriptionZh: 'Charon, Limbus Operator 因 Fractal 進場再次觸發進場異能！',
          };
          resolveCascadeBlock(
            (f.effect ?? '').replace(/\*\*/g, ''),
            this.makeEffectContext(state, f, dummyItem, pid)
          );
        }

        // Wildgrowth Fatestone: "[Guo Jia Bonus] Whenever another wind element object enters the field under your control, put a buff counter on Wildgrowth Fatestone. Then if there are six or more buff counters on Wildgrowth Fatestone, you may transform it."
        if (
          f.slug === 'wildgrowth-fatestone' &&
          pid === controllerId &&
          enteredCard.instanceId !== f.instanceId &&
          enteredCard.elements.some((e) => e.toUpperCase() === 'WIND')
        ) {
          const champ = pl.field.find((c) => c.instanceId === pl.championInstanceId);
          if (champ && /Guo Jia/i.test(champ.name)) {
            f.counters['buff'] = (f.counters['buff'] ?? 0) + 1;
            this.addLog(
              state,
              `Wildgrowth Fatestone: gained 1 buff counter (${f.counters['buff']}/6).`,
              `Wildgrowth Fatestone 觸發：放置 1 個 buff 指示物（${f.counters['buff']}/6）！`,
              pid
            );
            if (f.counters['buff'] >= 6) {
              this.openChoice(
                state,
                pid,
                'you-may-transform',
                'Wildgrowth Fatestone',
                'Wildgrowth Fatestone 已有 6 個以上 buff 指示物！是否將其轉化翻面為 Elder Mandrill？',
                [
                  { id: 'yes', label: '是，轉化翻面為 Elder Mandrill' },
                  { id: 'no', label: '否，保持現狀' },
                ],
                { sourceInstanceId: f.instanceId }
              );
            }
          }
        }

        // Crystalline Mirror: "Whenever a phantasia enters the field under your control, glimpse 1."
        if (
          f.slug === 'crystalline-mirror' &&
          pid === controllerId &&
          enteredCard.types.includes('PHANTASIA')
        ) {
          this.openDeckView(state, pid, 1, 'GLIMPSE', 'Crystalline Mirror（幻象進場觸發）', 0);
          this.addLog(
            state,
            `Crystalline Mirror triggered by ${enteredCard.name} -> Glimpse 1.`,
            `Crystalline Mirror 觸發（幻象 ${enteredCard.nameZh} 進場）→ 窺視 1（Glimpse 1）！`,
            pid
          );
        }

        // Wildgrowth Feline: "[Class Bonus] Whenever another Animal and/or Beast ally enters under your control, put a buff counter on CARDNAME."
        if (
          f.slug === 'wildgrowth-feline' &&
          pid === controllerId &&
          enteredCard.types.includes('ALLY') &&
          (enteredCard.subtypes.includes('ANIMAL') || enteredCard.subtypes.includes('BEAST')) &&
          matchesClassBonus(pl, f)
        ) {
          f.counters['buff'] = (f.counters['buff'] ?? 0) + 1;
          this.buffUnit(state, f.instanceId, 1, 1);
        }

        // Fraternal Garrison: "[Jin Bonus] Whenever another ally enters under your control, +1 power EOT."
        if (
          f.slug === 'fraternal-garrison' &&
          pid === controllerId &&
          enteredCard.types.includes('ALLY')
        ) {
          const champ = pl.field.find((c) => c.instanceId === pl.championInstanceId);
          if (champ && /Jin/i.test(champ.name)) {
            this.buffUnit(state, f.instanceId, 1, 0);
          }
        }

        // Airship Captain: "Whenever a domain enters under your control, deal 2 damage to target champion."
        if (
          f.slug === 'airship-captain' &&
          pid === controllerId &&
          enteredCard.types.includes('DOMAIN')
        ) {
          const oppId = state.playerOrder.find((id) => id !== pid);
          const oppChampId = oppId ? state.players[oppId]?.championInstanceId : null;
          if (oppChampId) this.dealDamage(state, oppChampId, 2, 'Airship Captain');
        }

        // Mad Tea Party: "Whenever an ally enters the field, recover 1."
        if (f.slug === 'mad-tea-party' && enteredCard.types.includes('ALLY')) {
          if (pl.championInstanceId) this.healUnit(state, pl.championInstanceId, 1);
        }

        // Meadowbloom Dryad: "[Class Bonus] Whenever CARDNAME or another ally enters under your control, put a buff counter on target ally."
        if (
          f.slug === 'meadowbloom-dryad' &&
          pid === controllerId &&
          enteredCard.types.includes('ALLY') &&
          matchesClassBonus(pl, f)
        ) {
          enteredCard.counters['buff'] = (enteredCard.counters['buff'] ?? 0) + 1;
          this.buffUnit(state, enteredCard.instanceId, 1, 1);
        }

        // Forest Cake: "[Class Bonus] Whenever an Animal or Beast ally enters under your control, you may sacrifice CARDNAME. If you do, put a buff counter on that ally."
        if (
          f.slug === 'forest-cake' &&
          pid === controllerId &&
          enteredCard.types.includes('ALLY') &&
          (enteredCard.subtypes.includes('ANIMAL') || enteredCard.subtypes.includes('BEAST')) &&
          matchesClassBonus(pl, f)
        ) {
          this.openChoice(
            state,
            pid,
            'forest-cake-trigger',
            'Forest Cake',
            `${enteredCard.nameZh} 進場！是否犧牲 Forest Cake 並在它身上放置 1 個 buff 指示物？`,
            [
              { id: 'yes', label: '是，犧牲並放置 1 個 buff 指示物' },
              { id: 'no', label: '否' },
            ],
            { sourceInstanceId: f.instanceId, allyInstanceId: enteredCard.instanceId }
          );
        }

        // Hot Cake: "Whenever an ally enters the field, you may sacrifice CARDNAME. If you do, +3 power EOT."
        if (f.slug === 'hot-cake' && enteredCard.types.includes('ALLY')) {
          this.openChoice(
            state,
            pid,
            'hot-cake-trigger',
            'Hot Cake',
            `${enteredCard.nameZh} 進場！是否犧牲 Hot Cake 使其本回合攻擊力 +3？`,
            [
              { id: 'yes', label: '是，犧牲並 +3 攻擊力' },
              { id: 'no', label: '否' },
            ],
            { sourceInstanceId: f.instanceId, allyInstanceId: enteredCard.instanceId }
          );
        }

        // Krustallan Ruins: "Whenever an ally enters under a player's control, rest that ally unless that player pays (1)."
        if (f.slug === 'krustallan-ruins' && enteredCard.types.includes('ALLY') && !enteredCard.rested) {
          const ctrlPlayer = state.players[controllerId];
          const canPay =
            (ctrlPlayer?.hand.length ?? 0) +
              (ctrlPlayer?.field.filter((u) => !u.rested && hasEffectiveReservable(ctrlPlayer, u)).length ?? 0) >=
            1;
          this.openChoice(
            state,
            controllerId,
            'krustallan-ruins-trigger',
            'Krustallan Ruins',
            `因場上的 Krustallan Ruins，${enteredCard.nameZh} 進場時除非支付 (1)，否則將橫置！`,
            [
              ...(canPay ? [{ id: 'pay', label: '支付 (1)（保持甦醒）' }] : []),
              { id: 'rest', label: '不支付（將該盟友橫置）' },
            ],
            { allyInstanceId: enteredCard.instanceId }
          );
        }
      }
    }
  }

  static triggerOnChampionLevelUp(state: GameState, playerId: string, newChamp: CardInstance): void {
    const player = state.players[playerId];
    if (!player) return;
    player.leveledUpThisTurn = true;
    // Liminal Guide: "Whenever your champion levels up, return this card from your graveyard to the field. If you do, it becomes ephemeral and draw a card."
    for (let i = player.graveyard.length - 1; i >= 0; i--) {
      if (player.graveyard[i].slug === 'liminal-guide') {
        const [lg] = player.graveyard.splice(i, 1);
        lg.zone = 'field';
        lg.ephemeral = true;
        lg.rested = false;
        player.field.push(lg);
        this.drawCards(state, playerId, 1);
        this.addLog(
          state,
          'Liminal Guide returned from graveyard (Ephemeral) on champion level up and drew 1 card!',
          'Liminal Guide 觸發（英雄升級）：從墓地以 Ephemeral 狀態返回場上並抽 1 張牌！',
          playerId
        );
        this.triggerOnObjectEntered(state, playerId, lg);
      }
    }
    for (const f of [...player.field]) {
      if (f.slug === 'hydrating-fractal' && player.championInstanceId) {
        this.healUnit(state, player.championInstanceId, 1);
      }
      if (f.slug === 'fractal-of-waves' && (newChamp.level ?? 0) === 3) {
        this.openChoice(
          state,
          playerId,
          'fractal-of-waves-trigger',
          'Fractal of Waves',
          '勇者升至 Lv.3！是否犧牲 Fractal of Waves 以抽 2 張牌放入記憶區？',
          [
            { id: 'yes', label: '是，犧牲並抽 2 張牌放入記憶區' },
            { id: 'no', label: '否' },
          ],
          { sourceInstanceId: f.instanceId }
        );
      }
    }
    this.triggerAngelicChannelingReturn(state, playerId, newChamp);
  }

  static makeEffectContext(
    state: GameState,
    source: CardInstance | undefined,
    stackItem: StackItem,
    controllerId: string
  ): EffectContext {
    return {
      state,
      source,
      stackItem,
      controllerId,
      drawCards: (pid, cnt) => this.drawCards(state, pid, cnt),
      drawIntoMemory: (pid, cnt) => this.drawIntoMemory(state, pid, cnt),
      dealDamage: (tid, amt, src) => this.dealDamage(state, tid, amt, src),
      buffUnit: (tid, p, l) => this.buffUnit(state, tid, p, l),
      healUnit: (tid, amt) => this.healUnit(state, tid, amt),
      addPreventDamage: (tid, amt) => this.addPreventDamage(state, tid, amt),
      grantMaterialize: (pid, cnt) => this.grantMaterialize(state, pid, cnt),
      openDeckView: (pid, cnt, m, s, d) => this.openDeckView(state, pid, cnt, m, s, d),
      openCardSelect: (pid, slug, sn, cards, minS, maxS, pl) =>
        this.openCardSelect(state, pid, slug, sn, cards, minS, maxS, pl),
      openChoice: (pid, slug, sn, pr, opts, pl) =>
        this.openChoice(state, pid, slug, sn, pr, opts, pl),
      openNameCard: (pid, slug, srcId, sn, pr, ft, pl) =>
        this.openNameCard(state, pid, slug, srcId, sn, pr, ft, pl),
      revealCards: (pid, sn, cards, note) => this.revealCardsToAll(state, pid, sn, cards, note),
      onNegated: (casterId, targetCtrlId) => this.triggerOnNegated(state, casterId, targetCtrlId),
      onObjectEntered: (ctrlId, card) => this.triggerOnObjectEntered(state, ctrlId, card),
      banishFromMemory: (pid, idxs) => this.banishFromMemory(state, pid, idxs),
      levelUpChampion: (pid) => this.levelUpChampion(state, pid),
      delevelChampion: (pid) => this.delevelChampion(state, pid),
      transformCard: (tid, wakeUp) => this.transformCard(state, tid, wakeUp),
      restUnit: (tid, r) => this.restUnit(state, tid, r),
      destroyOrBanish: (tid, z, isSac) => this.moveUnitToZone(state, tid, z, Boolean(isSac)),
      addLog: (en, zh, pid) => this.addLog(state, en, zh, pid),
    };
  }

  static delevelChampion(state: GameState, playerId: string): boolean {
    const player = state.players[playerId];
    if (!player) return false;
    const champIdx = player.field.findIndex((c) => c.instanceId === player.championInstanceId);
    if (champIdx < 0) return false;
    const curChamp = player.field[champIdx];
    if (!curChamp.lineageCards || curChamp.lineageCards.length <= 1) return false;

    const lineageCopy = [...curChamp.lineageCards];
    const poppedTop = lineageCopy.pop()!;
    const prevChamp = { ...lineageCopy[lineageCopy.length - 1] };

    // Return top card to Material Deck
    const returnedTop: CardInstance = {
      ...poppedTop,
      zone: 'materialDeck',
      rested: false,
      damage: 0,
      powerMod: 0,
      lifeMod: 0,
      counters: {},
      lineage: [],
      lineageCards: undefined,
    };
    player.materialDeck.push(returnedTop);

    // Restore previous Champion level with preserved damage & counters
    prevChamp.zone = 'field';
    prevChamp.damage = curChamp.damage;
    prevChamp.counters = { ...curChamp.counters };
    prevChamp.rested = curChamp.rested;
    prevChamp.lineage = lineageCopy.map((c) => c.name);
    prevChamp.lineageCards = lineageCopy;
    prevChamp.lineageElements = Array.from(
      new Set(lineageCopy.flatMap((c) => c.elements))
    );
    player.field.splice(champIdx, 1, prevChamp);
    player.championInstanceId = prevChamp.instanceId;

    this.addLog(
      state,
      `${player.name} deleveled ${curChamp.name} back to ${prevChamp.name}!`,
      `${player.name} 將英雄降級（Delevel）：${curChamp.nameZh} 返回物質牌組，恢復為 ${prevChamp.nameZh}！`,
      playerId
    );
    this.checkStateBasedActions(state);
    return true;
  }

  static transformCard(state: GameState, targetInstanceId: string, wakeUp = false): boolean {
    const found = this.findCardAnywhere(state, targetInstanceId);
    if (!found || found.zone !== 'field') return false;
    const card = found.card;
    const back = getTransformBackFace(card.slug);
    if (!back) {
      this.addLog(
        state,
        `${card.name} transformed (no back-face data found).`,
        `${card.nameZh} 已觸發轉化。`,
        found.player.id
      );
      return false;
    }
    const oldName = card.nameZh || card.name;
    card.slug = back.slug;
    card.name = back.name;
    card.nameZh = back.nameZh || back.name;
    card.types = [...back.types];
    card.subtypes = [...back.subtypes];
    card.classes = [...back.classes];
    card.elements = [...back.elements];
    card.power = back.power;
    card.life = back.life;
    card.level = back.level;
    card.durability = back.durability;
    card.effect = back.effect;
    card.effectZh =
      back.effectZh && back.effectZh !== back.effect
        ? back.effectZh
        : translator.ruleTranslate({
            uuid: card.instanceId,
            slug: back.slug,
            name: back.name,
            types: back.types,
            subtypes: back.subtypes,
            classes: back.classes,
            elements: back.elements,
            costMemory: null,
            costReserve: null,
            power: back.power,
            life: back.life,
            level: back.level,
            durability: back.durability,
            speed: false,
            effect: back.effect,
            effectRaw: back.effect,
            flavor: null,
            imageUrl: back.imageUrl,
            editions: [],
            setPrefix: '',
            rarity: 0,
            legality: null,
            scripted: true,
          }).effectZh;
    if (back.imageUrl) card.imageUrl = back.imageUrl;
    if (wakeUp) card.rested = false;

    this.addLog(
      state,
      `${oldName} transformed into ${card.name}!`,
      `${oldName} 轉化翻面為 ${card.nameZh}！`,
      found.player.id
    );
    this.checkStateBasedActions(state);
    return true;
  }

  static resolveChoice(
    state: GameState,
    playerId: string,
    optionId: string
  ): { ok: boolean; error?: string } {
    const res = this.resolveChoiceInner(state, playerId, optionId);
    const player = state.players[playerId];
    if (res.ok && player && !player.pendingChoice && player.pendingChoiceQueue && player.pendingChoiceQueue.length > 0) {
      player.pendingChoice = player.pendingChoiceQueue.shift()!;
    }
    return res;
  }

  private static resolveChoiceInner(
    state: GameState,
    playerId: string,
    optionId: string
  ): { ok: boolean; error?: string } {
    const player = state.players[playerId];
    if (!player || !player.pendingChoice) {
      return { ok: false, error: '目前沒有待選擇的效果。' };
    }
    const { slug, sourceName, payload } = player.pendingChoice;
    player.pendingChoice = null;
    const champ = player.field.find((c) => c.instanceId === player.championInstanceId);

    if (slug === 'the-looking-glass-start') {
      if (optionId === 'yes') {
        const lgIdx = player.materialDeck.findIndex((c) => c.slug === 'the-looking-glass');
        if (lgIdx >= 0) {
          const [lg] = player.materialDeck.splice(lgIdx, 1);
          lg.zone = 'field';
          player.field.push(lg);
          this.addLog(
            state,
            `${player.name} began the game with The Looking Glass on the field.`,
            `${player.name} 選擇開局將 The Looking Glass 直接放置於場上！`,
            playerId
          );
        }
      } else {
        this.addLog(
          state,
          `${player.name} kept The Looking Glass in Material Deck.`,
          `${player.name} 選擇將 The Looking Glass 留在物質牌組。`,
          playerId
        );
      }
      return { ok: true };
    }

    if (slug === 'fractal-of-insight') {
      if (optionId === 'yes') {
        const srcId = typeof payload?.sourceInstanceId === 'string' ? payload.sourceInstanceId : undefined;
        const fi = srcId ? player.field.find((c) => c.instanceId === srcId) : undefined;
        if (fi && !fi.rested) {
          fi.rested = true;
          this.openDeckView(state, playerId, 2, 'GLIMPSE', 'Fractal of Insight', 0);
          this.addLog(
            state,
            'Fractal of Insight rested -> Glimpse 2.',
            'Fractal of Insight 選擇橫置並窺視（Glimpse 2）。',
            playerId
          );
        }
      } else {
        this.addLog(
          state,
          'Fractal of Insight: declined rest/glimpse.',
          'Fractal of Insight：選擇不橫置。',
          playerId
        );
      }
      return { ok: true };
    }

    if (slug === 'fractal-of-rain-recollection') {
      const oppId = state.playerOrder.find((id) => id !== playerId);
      const targetPid = optionId === 'self' ? playerId : (oppId ?? playerId);
      const tp = state.players[targetPid];
      if (tp && tp.mainDeck.length > 0) {
        const milled = tp.mainDeck.shift()!;
        milled.zone = 'graveyard';
        tp.graveyard.push(milled);
        this.addLog(
          state,
          `Fractal of Rain (Imbued): ${tp.name} milled ${milled.name}.`,
          `Fractal of Rain（已灌注）【回憶階段】：${tp.name} 將牌庫頂的 ${milled.nameZh} 送入墓地！`,
          playerId
        );
      }
      return { ok: true };
    }

    if (slug === 'acquiescing-rejection-opp') {
      const targetStackId = typeof payload?.targetStackId === 'string' ? payload.targetStackId : '';
      const casterId = typeof payload?.casterId === 'string' ? payload.casterId : '';
      if (optionId === 'let_draw') {
        if (casterId) this.drawCards(state, casterId, 2);
        this.addLog(
          state,
          `${player.name} let opponent draw 2 cards to prevent Acquiescing Rejection negate.`,
          `${player.name} 選擇讓對手抽 2 張牌，保住堆疊上的卡牌不被反擊！`,
          playerId
        );
      } else {
        const idx = state.stack.findIndex((it) => it.id === targetStackId);
        if (idx >= 0) {
          const [negated] = state.stack.splice(idx, 1);
          const card = negated.payload?.card as CardInstance | undefined;
          if (card) {
            card.zone = 'banishment';
            player.banishment.push(card);
          }
          if (casterId) this.triggerOnNegated(state, casterId, playerId);
          this.addLog(
            state,
            `Acquiescing Rejection negated and banished ${negated.name}!`,
            `Acquiescing Rejection 反擊並放逐了 ${negated.nameZh}！`,
            casterId || playerId
          );
        }
      }
      return { ok: true };
    }

    if (slug === 'negate-pay-unless' || slug === 'frostbind-opp') {
      const targetStackId = typeof payload?.targetStackId === 'string' ? payload.targetStackId : '';
      const casterId = typeof payload?.casterId === 'string' ? payload.casterId : '';
      const payCost = typeof payload?.payCost === 'number' ? payload.payCost : 2;
      const dest = (payload?.destination as 'graveyard' | 'banishment' | 'memory' | 'materialDeck') || 'banishment';
      const srcLabel = typeof payload?.sourceLabel === 'string' ? payload.sourceLabel : sourceName;
      const glimpseOnNegate = typeof payload?.glimpseOnNegate === 'number' ? payload.glimpseOnNegate : 0;

      if (optionId === 'pay' || optionId === 'pay_2') {
        if (payCost === 0) {
          this.addLog(
            state,
            `${player.name} paid (0) to prevent ${srcLabel} negate.`,
            `${player.name} 支付了 (0)，保住堆疊上的卡牌不被 ${srcLabel} 反擊！`,
            playerId
          );
          return { ok: true };
        }
        const awakeReservables = player.field.filter(
          (f) => !f.rested && hasEffectiveReservable(player, f)
        );
        const payCandidates = [...awakeReservables, ...player.hand];
        if (payCandidates.length >= payCost) {
          this.openCardSelect(
            state,
            playerId,
            'negate-pay-select',
            `${srcLabel}：選擇 ${payCost} 張支付 (${payCost})（手牌進記憶區／場上 Reservable 橫置）`,
            payCandidates,
            payCost,
            payCost,
            {
              targetStackId,
              casterId,
              payCost,
              destination: dest,
              sourceLabel: srcLabel,
              glimpseOnNegate,
            }
          );
          return { ok: true };
        }
      }
      // Otherwise negate!
      const idx = state.stack.findIndex((it) => it.id === targetStackId);
      if (idx >= 0) {
        const [negated] = state.stack.splice(idx, 1);
        const card = negated.payload?.card as CardInstance | undefined;
        if (card && (negated.kind === 'CARD' || negated.kind === 'MATERIALIZE')) {
          card.zone = dest;
          player[dest].push(card);
        }
        if (casterId) this.triggerOnNegated(state, casterId, playerId);
        const destZh =
          dest === 'banishment' ? '並放逐' : dest === 'memory' ? '並放回記憶區' : '';
        this.addLog(
          state,
          `${srcLabel} negated ${negated.name} (${dest})!`,
          `${srcLabel} 反擊${destZh}了 ${negated.nameZh}！`,
          casterId || playerId
        );
        if (glimpseOnNegate > 0 && casterId) {
          this.openDeckView(state, casterId, glimpseOnNegate, 'GLIMPSE', srcLabel, 0);
        }
      }
      return { ok: true };
    }

    if (slug === 'negate-damage-unless') {
      const targetStackId = typeof payload?.targetStackId === 'string' ? payload.targetStackId : '';
      const casterId = typeof payload?.casterId === 'string' ? payload.casterId : '';
      const dmg = typeof payload?.damage === 'number' ? payload.damage : 1;
      const srcLabel = typeof payload?.sourceLabel === 'string' ? payload.sourceLabel : sourceName;
      if (optionId === 'take_damage' && champ) {
        champ.damage += dmg; // Unpreventable damage
        this.addLog(
          state,
          `${player.name}'s champion took ${dmg} unpreventable damage to prevent ${srcLabel}.`,
          `${player.name} 選擇讓英雄承受 ${dmg} 點不可防止傷害，保住堆疊上的卡牌不被 ${srcLabel} 反擊！`,
          playerId
        );
        this.checkStateBasedActions(state);
      } else {
        const idx = state.stack.findIndex((it) => it.id === targetStackId);
        if (idx >= 0) {
          const [negated] = state.stack.splice(idx, 1);
          const card = negated.payload?.card as CardInstance | undefined;
          if (card && negated.kind === 'CARD') {
            card.zone = 'graveyard';
            player.graveyard.push(card);
          }
          if (casterId) this.triggerOnNegated(state, casterId, playerId);
          this.addLog(
            state,
            `${srcLabel} negated ${negated.name}!`,
            `${srcLabel} 反擊了 ${negated.nameZh}！`,
            casterId || playerId
          );
        }
      }
      return { ok: true };
    }

    if (slug === 'modal-bullets') {
      const bullets = Array.isArray(payload?.bullets) ? (payload.bullets as string[]) : [];
      const srcId = typeof payload?.sourceInstanceId === 'string' ? payload.sourceInstanceId : undefined;
      const srcCard = srcId ? this.findCardAnywhere(state, srcId)?.card : undefined;
      const targetIds = Array.isArray(payload?.targetIds) ? (payload.targetIds as string[]) : [];
      const indices = optionId
        .replace(/^b_/, '')
        .split('_')
        .map((n) => parseInt(n, 10))
        .filter((n) => !Number.isNaN(n) && n >= 0 && n < bullets.length);
      for (const bi of indices) {
        const syntheticItem: StackItem = {
          id: uuid(),
          sourceInstanceId: srcId,
          slug: srcCard?.slug ?? slug,
          name: sourceName,
          nameZh: sourceName,
          controllerId: playerId,
          kind: 'TRIGGER',
          targetIds,
          description: sourceName,
          descriptionZh: sourceName,
        };
        resolveEffectClause(
          bullets[bi],
          this.makeEffectContext(state, srcCard, syntheticItem, playerId),
          true
        );
      }
      this.checkStateBasedActions(state);
      return { ok: true };
    }

    if (slug === 'constellatory-spire-trigger') {
      if (optionId === 'yes') {
        const srcId = typeof payload?.sourceInstanceId === 'string' ? payload.sourceInstanceId : '';
        const spire = player.field.find((f) => f.instanceId === srcId);
        const oppId = state.playerOrder.find((id) => id !== playerId);
        const oppChampId = oppId ? state.players[oppId]?.championInstanceId : null;
        if (spire && !spire.rested && oppChampId) {
          spire.rested = true;
          this.dealDamage(state, oppChampId, 2, 'The Constellatory Spire');
        }
      }
      return { ok: true };
    }

    if (slug === 'wildgrowth-fatestone-transform') {
      if (optionId === 'yes') {
        const srcId = typeof payload?.sourceInstanceId === 'string' ? payload.sourceInstanceId : '';
        if (srcId) this.transformCard(state, srcId);
      }
      return { ok: true };
    }

    if (slug === 'forest-cake-trigger') {
      if (optionId === 'yes') {
        const srcId = typeof payload?.sourceInstanceId === 'string' ? payload.sourceInstanceId : '';
        const allyId = typeof payload?.allyInstanceId === 'string' ? payload.allyInstanceId : '';
        if (srcId) this.moveUnitToZone(state, srcId, 'graveyard');
        const ally = allyId ? this.findCardAnywhere(state, allyId)?.card : undefined;
        if (ally) {
          ally.counters['buff'] = (ally.counters['buff'] ?? 0) + 1;
          this.buffUnit(state, ally.instanceId, 1, 1);
        }
      }
      return { ok: true };
    }

    if (slug === 'hot-cake-trigger') {
      if (optionId === 'yes') {
        const srcId = typeof payload?.sourceInstanceId === 'string' ? payload.sourceInstanceId : '';
        const allyId = typeof payload?.allyInstanceId === 'string' ? payload.allyInstanceId : '';
        if (srcId) this.moveUnitToZone(state, srcId, 'graveyard');
        if (allyId) this.buffUnit(state, allyId, 3, 0);
      }
      return { ok: true };
    }

    if (slug === 'krustallan-ruins-trigger') {
      const allyId = typeof payload?.allyInstanceId === 'string' ? payload.allyInstanceId : '';
      if (optionId === 'pay') {
        const awakeRes = player.field.find((f) => !f.rested && hasEffectiveReservable(player, f));
        if (awakeRes) {
          awakeRes.rested = true;
          this.addLog(state, `${player.name} rested ${awakeRes.name} to pay (1) for Krustallan Ruins.`, `${player.name} 橫置 ${awakeRes.nameZh} 支付 (1)，盟友保持甦醒！`, playerId);
        } else if (player.hand.length > 0) {
          const c = player.hand.shift()!;
          c.zone = 'memory';
          player.memory.push(c);
          this.addLog(state, `${player.name} paid (1) for Krustallan Ruins.`, `${player.name} 支付 (1)，盟友保持甦醒！`, playerId);
        } else if (allyId) {
          this.restUnit(state, allyId, true);
        }
      } else if (allyId) {
        this.restUnit(state, allyId, true);
      }
      return { ok: true };
    }

    if (slug === 'fractal-of-waves-trigger') {
      if (optionId === 'yes') {
        const srcId = typeof payload?.sourceInstanceId === 'string' ? payload.sourceInstanceId : '';
        if (srcId) {
          this.moveUnitToZone(state, srcId, 'graveyard');
          this.drawIntoMemory(state, playerId, 2);
          this.addLog(state, 'Fractal of Waves sacrificed -> drew 2 cards into memory.', 'Fractal of Waves 犧牲並抽了 2 張牌放入記憶區！', playerId);
        }
      }
      return { ok: true };
    }

    if (slug === 'geldus-choice') {
      const srcId = typeof payload?.sourceInstanceId === 'string' ? payload.sourceInstanceId : '';
      const gel = player.field.find((c) => c.instanceId === srcId) ?? player.field.find((c) => c.slug === 'geldus-terror-of-dorumegia');
      if (gel) {
        if (optionId === 'spellshroud') {
          gel.grantedSpellshroudUntilTurn = state.turnNumber + 1;
        } else {
          gel.grantedTauntUntilTurn = state.turnNumber + 1;
        }
        this.addLog(
          state,
          `Geldus gained ${optionId === 'spellshroud' ? 'Spellshroud' : 'Taunt'} until beginning of next turn.`,
          `Geldus 選擇獲得「${optionId === 'spellshroud' ? '法術護罩 (Spellshroud)' : '嘲諷 (Taunt)'}」直到你下個回合開始！`,
          playerId
        );
      }
      return { ok: true };
    }

    if (slug === 'innervate-agility-choice') {
      for (const u of player.field) {
        if (u.types.includes('CHAMPION') || u.types.includes('ALLY')) {
          if (optionId === 'stealth') {
            u.grantedStealthUntilTurn = state.turnNumber;
          } else {
            u.grantedSpellshroudUntilTurn = state.turnNumber;
          }
        }
      }
      this.addLog(
        state,
        `Innervate Agility: units you control gained ${optionId === 'stealth' ? 'Stealth' : 'Spellshroud'} until end of turn.`,
        `Innervate Agility：你控制的所有單位本回合獲得「${optionId === 'stealth' ? '潛行 (Stealth)' : '法術護罩 (Spellshroud)'}」！`,
        playerId
      );
      return { ok: true };
    }

    if (slug === 'prepare-choice') {
      const stackId = typeof payload?.stackId === 'string' ? payload.stackId : '';
      const reqPrep = typeof payload?.prepareCost === 'number' ? payload.prepareCost : 1;
      const item = state.stack.find((s) => s.id === stackId);
      if (optionId === 'yes' && champ && (champ.counters['preparation'] ?? 0) >= reqPrep && item?.cardSnapshot) {
        champ.counters['preparation'] -= reqPrep;
        item.cardSnapshot.prepared = true;
        this.addLog(
          state,
          `${sourceName}: removed ${reqPrep} preparation counter(s) -> became Prepared!`,
          `${sourceName}：移除 ${reqPrep} 個準備指示物，成為「已準備 (Prepared)」！`,
          playerId
        );
      }
      return { ok: true };
    }

    if (slug === 'critical-discard') {
      const critN = typeof payload?.criticalN === 'number' ? payload.criticalN : 1;
      const targetId = typeof payload?.targetInstanceId === 'string' ? payload.targetInstanceId : '';
      const baseDmg = typeof payload?.baseDamage === 'number' ? payload.baseDamage : 0;
      const srcName = typeof payload?.sourceName === 'string' ? payload.sourceName : sourceName;
      if (optionId === 'discard' && player.hand.length >= critN) {
        for (let i = 0; i < critN; i++) {
          const d = player.hand.shift()!;
          d.zone = 'graveyard';
          player.graveyard.push(d);
        }
        this.addLog(
          state,
          `${player.name} discarded ${critN} card(s) to prevent Critical doubling -> taking ${baseDmg} combat damage.`,
          `${player.name} 棄掉 ${critN} 張手牌阻止爆擊加倍，承受原本的 ${baseDmg} 點戰鬥傷害！`,
          playerId
        );
        if (targetId && baseDmg > 0) this.dealDamage(state, targetId, baseDmg, srcName, true);
      } else {
        const doubled = baseDmg * 2;
        this.addLog(
          state,
          `Critical triggered! Dealing doubled ${doubled} combat damage!`,
          `爆擊（Critical）觸發！造成加倍的 ${doubled} 點戰鬥傷害！`,
          playerId
        );
        if (targetId && doubled > 0) this.dealDamage(state, targetId, doubled, srcName, true);
      }
      return { ok: true };
    }

    if (slug === 'stifling-gyre-trigger') {
      const cardId = typeof payload?.allyInstanceId === 'string' ? payload.allyInstanceId : '';
      const allyCard = cardId ? this.findCardAnywhere(state, cardId)?.card : undefined;
      if (optionId === 'pay' && player.hand.length >= 4) {
        for (let i = 0; i < 4; i++) {
          const c = player.hand.shift()!;
          c.zone = 'memory';
          player.memory.push(c);
        }
        this.addLog(
          state,
          `${player.name} paid (4) for Stifling Gyre -> ${allyCard?.name ?? 'ally'} On Enter resolves!`,
          `${player.name} 支付了 (4)，成功保住 ${allyCard?.nameZh ?? '盟友'} 的進場效果！`,
          playerId
        );
        if (allyCard) {
          const syntheticItem: StackItem = {
            id: uuid(),
            sourceInstanceId: allyCard.instanceId,
            slug: allyCard.slug,
            name: allyCard.name,
            nameZh: allyCard.nameZh,
            controllerId: playerId,
            kind: 'CARD',
            targetIds: Array.isArray(payload?.targetIds) ? (payload.targetIds as string[]) : [],
            description: allyCard.name,
            descriptionZh: allyCard.nameZh,
            cardSnapshot: allyCard,
            payload: { card: allyCard },
          };
          resolveAutomaticEffect(this.makeEffectContext(state, allyCard, syntheticItem, playerId));
        }
      } else {
        this.addLog(
          state,
          `Stifling Gyre negated ${allyCard?.name ?? 'ally'}'s On Enter trigger!`,
          `Stifling Gyre 反擊了 ${allyCard?.nameZh ?? '盟友'} 的進場觸發！`,
          playerId
        );
      }
      return { ok: true };
    }

    if (slug === 'harness-lightning') {
      const srcId = typeof payload?.sourceInstanceId === 'string' ? payload.sourceInstanceId : undefined;
      const targetIds = Array.isArray(payload?.targetIds) ? (payload.targetIds as string[]) : [];
      if (optionId === 'empower') {
        if (champ) {
          champ.counters['empower'] = (champ.counters['empower'] ?? 0) + 4;
          this.addLog(
            state,
            'Harness Lightning: Empower 4 (banished).',
            'Harness Lightning：選擇 Empower 4，並將 Harness Lightning 放逐。',
            playerId
          );
        }
      } else {
        const allyTarget =
          (targetIds[0] ? this.findCardAnywhere(state, targetIds[0])?.card : undefined) ??
          player.field.find((c) => c.types.includes('ALLY'));
        if (allyTarget && allyTarget.types.includes('ALLY')) {
          this.buffUnit(state, allyTarget.instanceId, 4, 0);
          this.addLog(
            state,
            `Harness Lightning: ${allyTarget.name} gets +4 power until end of turn (banished).`,
            `Harness Lightning：選擇讓 ${allyTarget.nameZh} 直到回合結束 +4 攻擊力，並將 Harness Lightning 放逐。`,
            playerId
          );
        } else {
          this.addLog(
            state,
            'Harness Lightning: no ally target available (banished).',
            'Harness Lightning：場上無盟友目標，將 Harness Lightning 放逐。',
            playerId
          );
        }
      }
      if (srcId) {
        const gyIdx = player.graveyard.findIndex((c) => c.instanceId === srcId);
        if (gyIdx >= 0) {
          const [hl] = player.graveyard.splice(gyIdx, 1);
          hl.zone = 'banishment';
          player.banishment.push(hl);
        }
      }
      return { ok: true };
    }

    if (slug === 'seiryuu-azure-dragon-attack') {
      if (optionId === 'arcane_blast') {
        const abData = getCardDataFromCache('arcane-blast');
        if (abData) {
          const abInst = createInstance(abData, playerId, 'banishment');
          abInst.playableFromBanishment = true;
          abInst.ignoreElementalRequirements = true;
          player.banishment.push(abInst);
          this.addLog(
            state,
            'Seiryuu, Azure Dragon: generated Arcane Blast into Banishment (playable ignoring elemental requirements).',
            'Seiryuu, Azure Dragon【攻擊時】：生成一張 Arcane Blast 並放逐之（可在放逐區中無視屬性需求使用）！',
            playerId
          );
        }
      } else if (champ) {
        const arcaneCount = player.banishment.filter((c) =>
          c.elements.some((e) => e.toUpperCase() === 'ARCANE')
        ).length;
        const emp = arcaneCount + 2;
        champ.counters['empower'] = (champ.counters['empower'] ?? 0) + emp;
        this.addLog(
          state,
          `Seiryuu, Azure Dragon: Empower ${emp} (${arcaneCount} arcane cards in banishment + 2).`,
          `Seiryuu, Azure Dragon【攻擊時】：獲得 Empower ${emp}（放逐區 ${arcaneCount} 張 arcane 牌 + 2）！`,
          playerId
        );
      }
      // Queue remaining triggers from Seiryuu's Command ("trigger all of its on attack abilities twice")!
      const remaining = typeof payload?.remainingTriggers === 'number' ? payload.remainingTriggers : 0;
      const triggerIndex = typeof payload?.triggerIndex === 'number' ? payload.triggerIndex : 1;
      const totalTriggers = typeof payload?.totalTriggers === 'number' ? payload.totalTriggers : 1;
      if (remaining > 0) {
        this.openChoice(
          state,
          playerId,
          'seiryuu-azure-dragon-attack',
          `Seiryuu, Azure Dragon（第 ${triggerIndex + 1} / ${totalTriggers} 次觸發）`,
          `【Seiryuu's Command 額外觸發 · 第 ${triggerIndex + 1}/${totalTriggers} 次】【郭嘉加成】【攻擊時】請選擇一項效果：`,
          [
            { id: 'arcane_blast', label: '生成一張 Arcane Blast 並放逐之（放逐區中可無視屬性需求使用）' },
            { id: 'empower', label: '獲得 Empower X+2（X 為放逐區 arcane 屬性牌數量）' },
          ],
          {
            remainingTriggers: remaining - 1,
            triggerIndex: triggerIndex + 1,
            totalTriggers,
          }
        );
      }
      return { ok: true };
    }

    if (slug === 'dungeon-guide') {
      if (optionId === 'yes' && player.memory.length >= 2) {
        const idx1 = Math.floor(Math.random() * player.memory.length);
        let idx2 = Math.floor(Math.random() * (player.memory.length - 1));
        if (idx2 >= idx1) idx2++;
        const banished = this.banishFromMemory(state, playerId, [idx1, idx2]);
        const banishedNames = banished.map((c) => c.nameZh || c.name);
        const leveled = this.levelUpChampion(state, playerId);
        if (!leveled) {
          this.addLog(
            state,
            `Dungeon Guide banished 2 cards (${banishedNames.join(', ')}), but no compatible next-level Champion was found.`,
            `Dungeon Guide 從記憶區隨機放逐了 2 張牌（${banishedNames.join('、')}），但物質牌組沒有下一階勇者可升級。`,
            playerId
          );
        }
      } else {
        this.addLog(
          state,
          `Dungeon Guide: chose not to banish/level up.`,
          `Dungeon Guide：選擇不放逐記憶區卡牌，不進行勇者升級。`,
          playerId
        );
      }
      return { ok: true };
    }

    if (slug === 'you-may-clause') {
      if (optionId === 'yes' && payload?.clause) {
        const srcId = typeof payload.sourceInstanceId === 'string' ? payload.sourceInstanceId : undefined;
        const srcCard = srcId ? this.findCardAnywhere(state, srcId)?.card : undefined;
        const targetIds = Array.isArray(payload.targetIds) ? (payload.targetIds as string[]) : [];
        const syntheticItem: StackItem = {
          id: uuid(),
          sourceInstanceId: srcId,
          slug: srcCard?.slug ?? slug,
          name: sourceName,
          nameZh: sourceName,
          controllerId: playerId,
          kind: 'TRIGGER',
          targetIds,
          description: sourceName,
          descriptionZh: sourceName,
        };
        resolveEffectClause(
          String(payload.clause),
          this.makeEffectContext(state, srcCard, syntheticItem, playerId),
          true
        );
        this.checkStateBasedActions(state);
      } else {
        this.addLog(
          state,
          `${sourceName}: declined optional effect.`,
          `${sourceName}：選擇不發動可選效果。`,
          playerId
        );
      }
      return { ok: true };
    }

    if (slug === 'guo-jia-blessed-scion') {
      if (optionId === 'quest' && champ) {
        champ.counters['quest'] = (champ.counters['quest'] ?? 0) + 2;
        this.addLog(
          state,
          `${sourceName}: placed 2 quest counters on ${champ.name}.`,
          `${sourceName}：選擇放置 2 個 quest 指示物（目前 ${champ.counters['quest']} 個）。`,
          playerId
        );
      } else {
        this.drawCards(state, playerId, 1);
        this.addLog(
          state,
          `${sourceName}: chose not to place counters and drew 1 card.`,
          `${sourceName}：選擇不放指示物，改為抽 1 張牌！`,
          playerId
        );
      }
    } else if (slug === 'guo-jia-heavens-favored') {
      if (optionId === 'quest' && champ) {
        champ.counters['quest'] = (champ.counters['quest'] ?? 0) + 3;
        this.addLog(
          state,
          `${sourceName}: placed 3 quest counters on ${champ.name}.`,
          `${sourceName}：選擇放置 3 個 quest 指示物（目前 ${champ.counters['quest']} 個）。`,
          playerId
        );
      } else if (champ) {
        this.healUnit(state, champ.instanceId, 3);
        this.addLog(
          state,
          `${sourceName}: chose not to place counters and recovered 3 life.`,
          `${sourceName}：選擇不放指示物，改為回復 3 點生命！`,
          playerId
        );
      }
    } else if (slug === 'fabled-azurite-fatestone-end') {
      if (optionId === 'yes' && player.memory.length > 0) {
        const randIdx = Math.floor(Math.random() * player.memory.length);
        const [chosen] = this.banishFromMemory(state, playerId, [randIdx]);
        if (chosen) {
          this.drawCards(state, playerId, 1);
          this.addLog(
            state,
            `Fabled Azurite Fatestone (End Phase): randomly banished ${chosen.name} from Memory and drew 1 card.`,
            `Fabled Azurite Fatestone【結束階段】選擇發動：從記憶區隨機放逐了 ${chosen.nameZh}，並抽了 1 張牌！`,
            playerId
          );
        }
      } else {
        this.addLog(
          state,
          `Fabled Azurite Fatestone (End Phase): declined.`,
          `Fabled Azurite Fatestone【結束階段】選擇不發動。`,
          playerId
        );
      }
    } else if (slug === 'you-may-transform') {
      const srcId = typeof payload?.sourceInstanceId === 'string' ? payload.sourceInstanceId : '';
      const costType = typeof payload?.costType === 'string' ? payload.costType : '';
      if (optionId === 'yes' && srcId) {
        let paid = true;
        if (costType === 'pay_3') {
          if (player.hand.length >= 3) {
            for (let i = 0; i < 3; i++) {
              const c = player.hand.pop()!;
              c.zone = 'memory';
              player.memory.push(c);
            }
          } else {
            paid = false;
          }
        } else if (costType === 'banish_fm_gy') {
          const fmIdx = player.graveyard.findIndex((g) => hasKeyword(g, 'Floating Memory'));
          if (fmIdx >= 0) {
            const [b] = player.graveyard.splice(fmIdx, 1);
            b.zone = 'banishment';
            player.banishment.push(b);
          } else {
            paid = false;
          }
        }
        if (paid) {
          this.transformCard(state, srcId, Boolean(payload?.wakeUp));
        } else {
          this.addLog(state, `${sourceName}: could not pay transform cost.`, `${sourceName}：資源不足，無法轉化翻面。`, playerId);
        }
      } else {
        this.addLog(state, `${sourceName}: declined transform.`, `${sourceName}：選擇不進行轉化翻面。`, playerId);
      }
    }
    return { ok: true };
  }

  static openCardSelect(
    state: GameState,
    playerId: string,
    slug: string,
    sourceName: string,
    cards: CardInstance[],
    minSelect: number,
    maxSelect: number,
    payload?: Record<string, unknown>
  ): void {
    const player = state.players[playerId];
    if (!player || cards.length === 0) return;
    player.pendingDeckView = {
      id: uuid(),
      sourceName,
      mode: 'SELECT_CARDS',
      cards,
      drawAfter: 0,
      minSelect,
      maxSelect,
      slug,
      payload,
    };
    this.addLog(
      state,
      `${player.name} is selecting up to ${maxSelect} card(s) for ${sourceName}.`,
      `${player.name} 正在選擇至多 ${maxSelect} 張牌（${sourceName}）。`,
      playerId
    );
  }

  static openDeckView(
    state: GameState,
    playerId: string,
    count: number,
    mode: 'TOP_ONLY' | 'GLIMPSE' | 'CHOOSE_ONE_MEMORY',
    sourceName: string,
    drawAfter = 0
  ): void {
    const player = state.players[playerId];
    if (!player || player.mainDeck.length === 0) return;
    const cards = player.mainDeck.splice(0, Math.min(count, player.mainDeck.length));
    const starcallingEligibleIds =
      mode === 'GLIMPSE'
        ? cards.filter((c) => getStarcallingCost(c) !== null).map((c) => c.instanceId)
        : undefined;
    const hasAetherwingWeapon = player.field.some(
      (f) => f.types.includes('WEAPON') && (f.subtypes.includes('AETHERWING') || /aetherwing/i.test(f.name))
    );
    const aethercallingEligibleIds =
      mode === 'GLIMPSE' && hasAetherwingWeapon
        ? cards.filter((c) => hasAethercalling(c, player)).map((c) => c.instanceId)
        : undefined;
    player.pendingDeckView = {
      id: uuid(),
      sourceName,
      mode,
      cards,
      drawAfter,
      starcallingEligibleIds: starcallingEligibleIds?.length ? starcallingEligibleIds : undefined,
      aethercallingEligibleIds: aethercallingEligibleIds?.length ? aethercallingEligibleIds : undefined,
    };
    this.addLog(
      state,
      `${player.name} is looking at the top ${cards.length} card(s) of their deck (${sourceName}).`,
      `${player.name} 正在檢視牌庫頂的 ${cards.length} 張牌（${sourceName}）。`,
      playerId
    );
  }

  static resolveDeckView(
    state: GameState,
    playerId: string,
    topIds: string[],
    bottomIds: string[] = [],
    options?: { starcallInstanceId?: string; aethercallInstanceIds?: string[] }
  ): { ok: boolean; error?: string } {
    const player = state.players[playerId];
    if (!player || !player.pendingDeckView) {
      return { ok: false, error: '目前沒有待處理的牌庫檢視。' };
    }
    const { cards, drawAfter, sourceName, mode, maxSelect, slug, payload } = player.pendingDeckView;
    const byId = new Map(cards.map((c) => [c.instanceId, c]));

    // Official Keyword #35: Starcalling (Activate glimpsed card by paying Starcalling cost; put all other glimpsed cards on deck bottom)
    if (mode === 'GLIMPSE' && options?.starcallInstanceId) {
      const sc = byId.get(options.starcallInstanceId);
      const scCost = sc ? getStarcallingCost(sc) : null;
      if (sc && scCost !== null) {
        const champ = player.field.find((c) => c.instanceId === player.championInstanceId);
        const freeOnce = champ?.slug === 'arisanna-astral-zenith' && (champ.abilityActivationCount ?? 0) === 0;
        const effectiveCost = freeOnce ? 0 : scCost;
        if (player.hand.length < effectiveCost) {
          return { ok: false, error: `手牌不足以支付 Starcalling 費用 (${effectiveCost})！` };
        }
        if (freeOnce && champ) champ.abilityActivationCount = 1;
        for (let i = 0; i < effectiveCost; i++) {
          const paid = player.hand.pop()!;
          paid.zone = 'memory';
          player.memory.push(paid);
        }
        byId.delete(sc.instanceId);
        for (const rem of byId.values()) {
          rem.zone = 'mainDeck';
          player.mainDeck.push(rem);
        }
        player.pendingDeckView = null;
        sc.zone = 'field';
        state.stack.push({
          id: uuid(),
          sourceInstanceId: sc.instanceId,
          slug: sc.slug,
          name: sc.name,
          nameZh: sc.nameZh,
          controllerId: playerId,
          kind: 'CARD',
          targetIds: [],
          description: `${player.name} Starcalled ${sc.name} (cost ${effectiveCost})`,
          descriptionZh: `${player.name} 透過 Starcalling（費用 ${effectiveCost}）使用 ${sc.nameZh}，其餘窺視牌置於牌庫底！`,
          cardSnapshot: sc,
          payload: { card: sc },
        });
        state.consecutivePasses = 0;
        this.addLog(
          state,
          `${player.name} activated ${sc.name} via Starcalling (cost ${effectiveCost}); put remaining glimpsed cards on deck bottom.`,
          `${player.name} 透過 Starcalling（費用 ${effectiveCost}）啟動 ${sc.nameZh}，並將其餘窺視牌放至牌庫底！`,
          playerId
        );
        if (drawAfter > 0) this.drawCards(state, playerId, drawAfter);
        return { ok: true };
      }
    }

    // Official Keyword #36: Aethercalling (Load glimpsed card into controlled Aetherwing weapon)
    if (mode === 'GLIMPSE' && options?.aethercallInstanceIds?.length) {
      const aetherwing = player.field.find(
        (f) => f.types.includes('WEAPON') && (f.subtypes.includes('AETHERWING') || /aetherwing/i.test(f.name))
      );
      if (aetherwing) {
        let loaded = 0;
        for (const aid of options.aethercallInstanceIds) {
          const ac = byId.get(aid);
          if (ac && hasAethercalling(ac, player)) {
            byId.delete(aid);
            ac.zone = 'banishment';
            player.banishment.push(ac);
            aetherwing.counters['loaded'] = (aetherwing.counters['loaded'] ?? 0) + 1;
            loaded++;
          }
        }
        if (loaded > 0) {
          this.addLog(
            state,
            `${player.name} loaded ${loaded} Aethercalling card(s) into ${aetherwing.name}.`,
            `${player.name} 透過 Aethercalling 將 ${loaded} 張牌裝填至 ${aetherwing.nameZh}！`,
            playerId
          );
        }
      }
    }

    if (mode === 'SELECT_CARDS') {
      const limit = maxSelect ?? cards.length;
      const minReq = player.pendingDeckView.minSelect ?? 0;
      const chosenIds = topIds.slice(0, limit);
      if (chosenIds.length < minReq && cards.length >= minReq) {
        return { ok: false, error: `必須至少選擇 ${minReq} 張牌（目前僅選了 ${chosenIds.length} 張）！` };
      }
      player.pendingDeckView = null;

      if (slug === 'negate-pay-select') {
        const targetStackId = typeof payload?.targetStackId === 'string' ? payload.targetStackId : '';
        const casterId = typeof payload?.casterId === 'string' ? payload.casterId : '';
        const payCost = typeof payload?.payCost === 'number' ? payload.payCost : 1;
        const dest = (payload?.destination as 'graveyard' | 'banishment' | 'memory' | 'materialDeck') || 'banishment';
        const srcLabel = typeof payload?.sourceLabel === 'string' ? payload.sourceLabel : sourceName;
        const glimpseOnNegate = typeof payload?.glimpseOnNegate === 'number' ? payload.glimpseOnNegate : 0;

        if (chosenIds.length === payCost) {
          let paidCount = 0;
          for (const id of chosenIds) {
            const fObj = player.field.find((f) => f.instanceId === id && !f.rested && hasEffectiveReservable(player, f));
            if (fObj) {
              fObj.rested = true;
              paidCount++;
              this.addLog(state, `${player.name} rested ${fObj.name} (Reservable) to pay 1 for ${srcLabel}.`, `${player.name} 橫置 ${fObj.nameZh}（Reservable）支付 1 點費用。`, playerId);
            } else {
              const hIdx = player.hand.findIndex((c) => c.instanceId === id);
              if (hIdx >= 0) {
                const [c] = player.hand.splice(hIdx, 1);
                c.zone = 'memory';
                player.memory.push(c);
                paidCount++;
              }
            }
          }
          if (paidCount === payCost) {
            this.addLog(
              state,
              `${player.name} paid (${payCost}) to prevent ${srcLabel} negate!`,
              `${player.name} 已支付 (${payCost})，成功保住堆疊上的卡牌不被 ${srcLabel} 反擊！`,
              playerId
            );
            return { ok: true };
          }
        }
        // Fallback: negate if payment incomplete
        const idx = state.stack.findIndex((it) => it.id === targetStackId);
        if (idx >= 0) {
          const [negated] = state.stack.splice(idx, 1);
          const card = negated.payload?.card as CardInstance | undefined;
          if (card && (negated.kind === 'CARD' || negated.kind === 'MATERIALIZE')) {
            card.zone = dest;
            player[dest].push(card);
          }
          if (casterId) this.triggerOnNegated(state, casterId, playerId);
          this.addLog(
            state,
            `${srcLabel} negated ${negated.name}!`,
            `${srcLabel} 反擊了 ${negated.nameZh}！`,
            casterId || playerId
          );
          if (glimpseOnNegate > 0 && casterId) {
            this.openDeckView(state, casterId, glimpseOnNegate, 'GLIMPSE', srcLabel, 0);
          }
        }
        return { ok: true };
      }

      if (slug === 'enfeebling-orb-opp') {
        const movedCount = chosenIds.length;
        for (const id of chosenIds) {
          const hIdx = player.hand.findIndex((c) => c.instanceId === id);
          if (hIdx >= 0) {
            const [c] = player.hand.splice(hIdx, 1);
            c.zone = 'memory';
            player.memory.push(c);
          }
        }
        this.addLog(
          state,
          `Enfeebling Orb: ${player.name} put ${movedCount} card(s) from hand into memory.`,
          `Enfeebling Orb：${player.name} 選擇了 ${movedCount} 張手牌放入記憶區！`,
          playerId
        );
        return { ok: true };
      }

      if (slug === 'return-to-the-archive') {
        const chosenId = chosenIds[0];
        if (chosenId) {
          const fObj = player.field.find((c) => c.instanceId === chosenId && c.types.includes('REGALIA'));
          if (fObj) {
            this.moveUnitToZone(state, fObj.instanceId, 'graveyard');
            if (player.championInstanceId) {
              this.healUnit(state, player.championInstanceId, 2);
            }
            this.drawCards(state, playerId, 1);
            this.addLog(
              state,
              `Return to the Archive: sacrificed ${fObj.name}, recovered 2, and drew 1 card!`,
              `Return to the Archive：犧牲了 ${fObj.nameZh}，回復 2 點生命並抽 1 張牌！`,
              playerId
            );
          }
        } else {
          this.addLog(
            state,
            'Return to the Archive: chose not to sacrifice a regalia.',
            'Return to the Archive：選擇不犧牲王權。',
            playerId
          );
        }
        return { ok: true };
      }

      if (slug === 'sacrifice-powercell-draw') {
        const chosenId = chosenIds[0];
        if (chosenId) {
          const fObj = player.field.find((c) => c.instanceId === chosenId);
          if (fObj) {
            this.moveUnitToZone(state, fObj.instanceId, 'graveyard');
            this.drawCards(state, playerId, 1);
            this.addLog(
              state,
              `${sourceName}: sacrificed Powercell and drew 1 card.`,
              `${sourceName}：犧牲了 Powercell 並抽 1 張牌！`,
              playerId
            );
          }
        }
        return { ok: true };
      }

      if (slug === 'frostsworn-paladin') {
        const chosenId = chosenIds[0];
        if (chosenId) {
          const gIdx = player.graveyard.findIndex((c) => c.instanceId === chosenId);
          if (gIdx >= 0) {
            const [banished] = player.graveyard.splice(gIdx, 1);
            banished.zone = 'banishment';
            player.banishment.push(banished);
            this.drawCards(state, playerId, 1);
            const srcId = typeof payload?.sourceInstanceId === 'string' ? payload.sourceInstanceId : '';
            const paladin = player.field.find((c) => c.instanceId === srcId) ?? player.field.find((c) => c.slug === 'frostsworn-paladin');
            if (paladin) {
              paladin.counters['buff'] = (paladin.counters['buff'] ?? 0) + 1;
              this.buffUnit(state, paladin.instanceId, 1, 1);
            }
            this.addLog(
              state,
              `Frostsworn Paladin banished ${banished.name} from graveyard, drew 1 card, and gained a buff counter!`,
              `Frostsworn Paladin 從墓地放逐了 ${banished.nameZh}，抽了 1 張牌並獲得 1 個 buff 指示物！`,
              playerId
            );
          }
        } else {
          this.addLog(state, 'Frostsworn Paladin: declined banishing from graveyard.', 'Frostsworn Paladin：選擇不從墓地放逐。', playerId);
        }
        return { ok: true };
      }

      if (slug === 'fractal-of-refreshment') {
        const movedCards: CardInstance[] = [];
        for (const id of chosenIds) {
          const mIdx = player.memory.findIndex((c) => c.instanceId === id);
          if (mIdx >= 0) {
            const [c] = player.memory.splice(mIdx, 1);
            c.zone = 'mainDeck';
            player.mainDeck.push(c);
            movedCards.push(c);
          }
        }
        if (movedCards.length > 0) {
          const movedNames = movedCards.map((c) => c.nameZh || c.name);
          this.revealCardsToAll(
            state,
            playerId,
            'Fractal of Refreshment',
            movedCards,
            `從記憶區展示並將 ${movedCards.length} 張水屬性牌放到牌庫底，並抽 ${movedCards.length} 張牌放入記憶區！`
          );
          this.drawIntoMemory(state, playerId, movedCards.length);
          this.addLog(
            state,
            `Fractal of Refreshment revealed & put ${movedNames.length} water card(s) on bottom of deck and drew ${movedNames.length} into memory.`,
            `Fractal of Refreshment 展示並將 ${movedNames.length} 張水屬性牌（${movedNames.join('、')}）放到牌庫底，並抽了 ${movedNames.length} 張牌放入記憶區！`,
            playerId
          );
        } else {
          this.addLog(state, 'Fractal of Refreshment: chose 0 cards.', 'Fractal of Refreshment：選擇不放回牌庫底。', playerId);
        }
        return { ok: true };
      }

      if (slug === 'ciel-omen-activate') {
        const chosenId = chosenIds[0];
        if (chosenId) {
          const bIdx = player.banishment.findIndex((c) => c.instanceId === chosenId);
          if (bIdx >= 0) {
            const [omenCard] = player.banishment.splice(bIdx, 1);
            omenCard.zone = 'field';
            state.stack.push({
              id: uuid(),
              sourceInstanceId: omenCard.instanceId,
              slug: omenCard.slug,
              name: omenCard.name,
              nameZh: omenCard.nameZh,
              controllerId: playerId,
              kind: 'CARD',
              targetIds: [],
              description: `${player.name} activated Omen ${omenCard.name} via Ciel, Omenbringer (Lineage Release)`,
              descriptionZh: `${player.name} 透過 Ciel, Omenbringer【血脈解放】啟動了 Omen「${omenCard.nameZh}」！`,
              cardSnapshot: omenCard,
              payload: { card: omenCard },
            });
            state.consecutivePasses = 0;
            this.addLog(
              state,
              `Ciel, Omenbringer (Lineage Release): activated Omen ${omenCard.name}.`,
              `Ciel, Omenbringer【血脈解放】：啟動了 Omen「${omenCard.nameZh}」！`,
              playerId
            );
          }
        }
        return { ok: true };
      }

      if (slug === 'ciel-valet-omen') {
        const chosenId = chosenIds[0];
        if (chosenId) {
          const hIdx = player.hand.findIndex((c) => c.instanceId === chosenId);
          const gIdx = hIdx < 0 ? player.graveyard.findIndex((c) => c.instanceId === chosenId) : -1;
          const srcZone = hIdx >= 0 ? 'hand' : gIdx >= 0 ? 'graveyard' : null;
          const idx = hIdx >= 0 ? hIdx : gIdx;
          if (srcZone && idx >= 0) {
            const [oc] = player[srcZone].splice(idx, 1);
            oc.zone = 'banishment';
            oc.counters['omen'] = (oc.counters['omen'] ?? 0) + 1;
            player.banishment.push(oc);
            this.addLog(
              state,
              `Ciel, Loyal Valet (Inherited Effect): banished ${oc.name} with an omen counter!`,
              `Ciel, Loyal Valet【繼承效果】：放逐 ${oc.nameZh} 並放置 1 個 omen 指示物！`,
              playerId
            );
          }
        }
        return { ok: true };
      }

      if (slug === 'diao-chan-memory-spell') {
        const chosenId = chosenIds[0];
        if (!chosenId) {
          this.addLog(state, 'Diao Chan, Enchantress: cancelled memory spell.', 'Diao Chan：取消從記憶區施放法術。', playerId);
          return { ok: true };
        }
        const mIdx = player.memory.findIndex((c) => c.instanceId === chosenId);
        const champ = player.field.find((c) => c.instanceId === player.championInstanceId);
        if (mIdx >= 0 && champ) {
          const spell = player.memory[mIdx];
          const cost = calculateEffectiveCost(player, spell, 'PLAY_CARD', state);
          const have = champ.counters['glimmer'] ?? 0;
          if (have < cost) {
            return { ok: false, error: `glimmer 指示物不足（需要 ${cost}，目前 ${have}）！` };
          }
          // If the chosen spell requires a field target (e.g. Shimmering Refraction!), let player choose ANY legal target!
          const req = getTargetRequirement(spell.effect, 'PLAY_CARD');
          if (req.needsTarget) {
            const validTargets = state.playerOrder.flatMap((pid) => {
              const pl = state.players[pid];
              return pl.field.filter((u) => {
                if (hasEffectiveOmnishroud(u)) return false;
                if (spell.subtypes.includes('SPELL') && hasEffectiveSpellshroud(state, pl, u)) return false;
                if (req.allowedTypes && !req.allowedTypes.some((t) => u.types.includes(t))) return false;
                if (req.allyOnly && !u.types.includes('ALLY')) return false;
                if (req.championOnly && !u.types.includes('CHAMPION')) return false;
                if (req.nonChampionOnly && u.types.includes('CHAMPION')) return false;
                if (!req.allowedTypes && !req.allyOnly && !req.championOnly && !req.nonChampionOnly) {
                  if (!u.types.includes('ALLY') && !u.types.includes('CHAMPION')) return false;
                }
                if (req.requiredSubtype && !u.subtypes.includes(req.requiredSubtype)) return false;
                if (req.controllerFilter === 'SELF' && pid !== playerId) return false;
                if (req.controllerFilter === 'OPPONENT' && pid === playerId) return false;
                return true;
              });
            });
            if (validTargets.length > 0) {
              this.openCardSelect(
                state,
                playerId,
                'diao-chan-memory-spell-target',
                `${spell.nameZh || spell.name}：選擇效果目標（${req.labelZh}）`,
                validTargets,
                req.required ? 1 : 0,
                1,
                { spellInstanceId: spell.instanceId }
              );
              return { ok: true };
            }
          }
          champ.counters['glimmer'] = have - cost;
          player.memory.splice(mIdx, 1);
          spell.activatedFromMemory = true;
          spell.zone = 'field';
          player.playedTypesThisTurn = Array.from(
            new Set([...(player.playedTypesThisTurn ?? []), ...spell.types, ...spell.subtypes])
          );

          const stackItem: StackItem = {
            id: uuid(),
            sourceInstanceId: spell.instanceId,
            slug: spell.slug,
            name: spell.name,
            nameZh: spell.nameZh,
            controllerId: playerId,
            kind: 'CARD',
            targetIds: [],
            description: `${player.name} activates ${spell.name} from Memory (Diao Chan)`,
            descriptionZh: `${player.name} 透過貂蟬從記憶區施放 ${spell.nameZh}`,
            cardSnapshot: spell,
            payload: { card: spell, activatedFromMemory: true },
          };
          state.stack.push(stackItem);
          state.consecutivePasses = 0;
          this.addLog(state, stackItem.description, stackItem.descriptionZh, playerId);
        }
        return { ok: true };
      }

      if (slug === 'diao-chan-memory-spell-target') {
        const spellId = typeof payload?.spellInstanceId === 'string' ? payload.spellInstanceId : '';
        const mIdx = player.memory.findIndex((c) => c.instanceId === spellId);
        const champ = player.field.find((c) => c.instanceId === player.championInstanceId);
        if (mIdx >= 0 && champ) {
          const spell = player.memory[mIdx];
          const cost = calculateEffectiveCost(player, spell, 'PLAY_CARD', state);
          const have = champ.counters['glimmer'] ?? 0;
          if (have < cost) {
            return { ok: false, error: `glimmer 指示物不足（需要 ${cost}，目前 ${have}）！` };
          }
          champ.counters['glimmer'] = have - cost;
          player.memory.splice(mIdx, 1);
          spell.activatedFromMemory = true;
          spell.zone = 'field';
          player.playedTypesThisTurn = Array.from(
            new Set([...(player.playedTypesThisTurn ?? []), ...spell.types, ...spell.subtypes])
          );

          const stackItem: StackItem = {
            id: uuid(),
            sourceInstanceId: spell.instanceId,
            slug: spell.slug,
            name: spell.name,
            nameZh: spell.nameZh,
            controllerId: playerId,
            kind: 'CARD',
            targetIds: chosenIds[0] ? [chosenIds[0]] : [],
            description: `${player.name} activates ${spell.name} from Memory (Diao Chan)`,
            descriptionZh: `${player.name} 透過貂蟬從記憶區施放 ${spell.nameZh}`,
            cardSnapshot: spell,
            payload: { card: spell, activatedFromMemory: true },
          };
          state.stack.push(stackItem);
          state.consecutivePasses = 0;
          this.addLog(state, stackItem.description, stackItem.descriptionZh, playerId);
        }
        return { ok: true };
      }

      if (slug === 'angelic-channeling') {
        const banishedNames: string[] = [];
        const banishedCards: CardInstance[] = [];
        const memIndicesToBanish: number[] = [];

        for (const id of chosenIds) {
          const mIdx = player.memory.findIndex((c) => c.instanceId === id);
          if (mIdx >= 0) {
            memIndicesToBanish.push(mIdx);
          } else {
            const hIdx = player.hand.findIndex((c) => c.instanceId === id);
            if (hIdx >= 0) {
              const [c] = player.hand.splice(hIdx, 1);
              c.zone = 'banishment';
              player.banishment.push(c);
              banishedNames.push(c.nameZh || c.name);
              banishedCards.push(c);
            }
          }
        }
        if (memIndicesToBanish.length > 0) {
          const banishedMem = this.banishFromMemory(state, playerId, memIndicesToBanish);
          for (const c of banishedMem) {
            banishedNames.push(c.nameZh || c.name);
            banishedCards.push(c);
          }
        }

        if (banishedCards.length > 0) {
          player.angelicChannelingBanished = [
            ...(player.angelicChannelingBanished ?? []),
            ...banishedCards,
          ];
          this.drawIntoMemory(state, playerId, banishedCards.length);
          this.addLog(
            state,
            `Angelic Channeling banished ${banishedCards.length} advanced card(s) and drew ${banishedCards.length} into Memory.`,
            `Angelic Channeling 放逐了 ${banishedCards.length} 張進階屬性牌（${banishedNames.join('、')}），並抽了 ${banishedCards.length} 張牌放入記憶區！`,
            playerId
          );
        } else {
          this.addLog(
            state,
            `Angelic Channeling: chose not to banish any cards.`,
            `Angelic Channeling：選擇不放逐任何牌。`,
            playerId
          );
        }
      }
      return { ok: true };
    }

    if (mode === 'CHOOSE_ONE_MEMORY') {
      const memId = topIds[0] ?? cards[0]?.instanceId;
      const chosenMem = memId ? byId.get(memId) : undefined;
      if (chosenMem) {
        byId.delete(chosenMem.instanceId);
        chosenMem.zone = 'memory';
        player.memory.push(chosenMem);
      }
      const bottomNames: string[] = [];
      for (const rem of byId.values()) {
        rem.zone = 'mainDeck';
        player.mainDeck.push(rem);
        bottomNames.push(rem.nameZh || rem.name);
      }
      player.pendingDeckView = null;
      this.addLog(
        state,
        `${player.name} put ${chosenMem?.name ?? ''} into Memory and ${bottomNames.join(', ')} on bottom of deck (${sourceName}).`,
        `${player.name} 將 ${chosenMem?.nameZh ?? ''} 放入記憶區，${bottomNames.join('、')} 放回牌庫底（${sourceName}）。`,
        playerId
      );
      return { ok: true };
    }

    const topCards: CardInstance[] = [];
    for (const id of topIds) {
      const c = byId.get(id);
      if (c) {
        topCards.push(c);
        byId.delete(id);
      }
    }
    const bottomCards: CardInstance[] = [];
    for (const id of bottomIds) {
      const c = byId.get(id);
      if (c) {
        bottomCards.push(c);
        byId.delete(id);
      }
    }
    // Any remaining cards go on top in original order
    for (const rem of byId.values()) {
      topCards.push(rem);
    }

    // Put topCards at front of mainDeck (index 0 = top) and bottomCards at end
    player.mainDeck.unshift(...topCards);
    player.mainDeck.push(...bottomCards);
    player.pendingDeckView = null;

    this.addLog(
      state,
      `${player.name} returned ${topCards.length} card(s) to top and ${bottomCards.length} to bottom (${sourceName}).`,
      `${player.name} 已將 ${topCards.length} 張牌放回牌庫頂、${bottomCards.length} 張牌放到牌庫底（${sourceName}）。`,
      playerId
    );

    if (drawAfter > 0) {
      this.drawCards(state, playerId, drawAfter);
      this.addLog(
        state,
        `${player.name} drew ${drawAfter} card(s) from ${sourceName}.`,
        `${player.name} 因 ${sourceName} 抽了 ${drawAfter} 張牌。`,
        playerId
      );
    }
    return { ok: true };
  }

  static triggerAngelicChannelingReturn(state: GameState, playerId: string, champ: CardInstance): void {
    const player = state.players[playerId];
    if (!player || (champ.level ?? 0) !== 3) return;
    const tracked = player.angelicChannelingBanished;
    if (!tracked || tracked.length === 0) return;

    const toReturn: CardInstance[] = [];
    for (const bc of tracked) {
      const idx = player.banishment.findIndex((c) => c.instanceId === bc.instanceId);
      if (idx >= 0) {
        const [removed] = player.banishment.splice(idx, 1);
        removed.zone = 'mainDeck';
        toReturn.push(removed);
      }
    }
    player.angelicChannelingBanished = [];
    if (toReturn.length > 0) {
      if (!player.pendingDeckView) {
        player.pendingDeckView = {
          id: uuid(),
          sourceName: 'Angelic Channeling（Lv.3 延遲觸發）',
          mode: 'GLIMPSE',
          cards: toReturn,
          drawAfter: 0,
        };
      } else {
        player.mainDeck.unshift(...toReturn);
      }
      this.addLog(
        state,
        `Angelic Channeling: champion reached Lv.3 -> returning ${toReturn.length} banished card(s) to top/bottom of deck.`,
        `Angelic Channeling 觸發：勇者升至 Lv.3，將放逐的 ${toReturn.length} 張牌依任意順序放回牌庫頂或牌庫底！`,
        playerId
      );
    }
  }

  static levelUpChampion(state: GameState, playerId: string): boolean {
    const player = state.players[playerId];
    if (!player) return false;
    const currentChampIdx = player.field.findIndex(
      (c) => c.instanceId === player.championInstanceId
    );
    if (currentChampIdx < 0) return false;
    const currentChamp = player.field[currentChampIdx];
    const nextLevel = (currentChamp.level ?? 0) + 1;

    const nextIdx = player.materialDeck.findIndex(
      (c) => c.types.includes('CHAMPION') && c.level === nextLevel
    );
    if (nextIdx < 0) return false;

    const [nextChamp] = player.materialDeck.splice(nextIdx, 1);
    nextChamp.damage = currentChamp.damage;
    nextChamp.lineage = [...currentChamp.lineage, nextChamp.name];
    nextChamp.lineageCards = [
      ...(currentChamp.lineageCards ?? [{ ...currentChamp, lineageCards: undefined }]),
      { ...nextChamp, lineageCards: undefined },
    ];
    nextChamp.lineageElements = Array.from(new Set([...(currentChamp.lineageElements ?? currentChamp.elements), ...nextChamp.elements]));
    nextChamp.counters = { ...currentChamp.counters };
    nextChamp.zone = 'field';
    player.field.splice(currentChampIdx, 1, nextChamp);
    player.championInstanceId = nextChamp.instanceId;

    this.addLog(
      state,
      `${player.name}'s champion leveled up into ${nextChamp.name}!`,
      `${player.name} 的英雄升級為 ${nextChamp.nameZh}！`,
      playerId
    );

    const syntheticItem: StackItem = {
      id: uuid(),
      sourceInstanceId: nextChamp.instanceId,
      slug: nextChamp.slug,
      name: nextChamp.name,
      nameZh: nextChamp.nameZh,
      controllerId: playerId,
      kind: 'MATERIALIZE',
      targetIds: [],
      description: `${player.name}'s champion leveled up into ${nextChamp.name}`,
      descriptionZh: `${player.name} 的英雄升級為 ${nextChamp.nameZh}`,
      cardSnapshot: nextChamp,
      payload: { card: nextChamp },
    };
    resolveAutomaticEffect(this.makeEffectContext(state, nextChamp, syntheticItem, playerId));
    this.triggerOnChampionLevelUp(state, playerId, nextChamp);
    this.checkStateBasedActions(state);
    return true;
  }

  static dealDamage(
    state: GameState,
    targetInstanceId: string,
    amount: number,
    sourceName: string,
    isCombatDamage = false
  ): void {
    const found = this.findCardAnywhere(state, targetInstanceId);
    if (!found || found.zone !== 'field') return;
    // Crimson Prescience: prevent damage from named source to champion
    if (found.card.types.includes('CHAMPION') && state.preventDamageByName?.length) {
      const blocked = state.preventDamageByName.some(
        (p) =>
          p.playerId === found.player.id &&
          p.cardName.toLowerCase() === sourceName.toLowerCase()
      );
      if (blocked) {
        this.addLog(
          state,
          `Crimson Prescience prevented ${amount} damage from ${sourceName}!`,
          `Crimson Prescience 防止了來自「${sourceName}」的 ${amount} 點傷害！`,
          found.player.id
        );
        return;
      }
    }
    // Official Bulwark ruling: If combat damage would be dealt to a unit with bulwark counters, remove 1 and prevent that damage
    if (isCombatDamage && amount > 0 && (found.card.counters['bulwark'] ?? 0) > 0) {
      found.card.counters['bulwark'] -= 1;
      this.addLog(
        state,
        `${found.card.name} removed a bulwark counter to prevent ${amount} combat damage!`,
        `${found.card.nameZh} 移除 1 個壁壘（Bulwark）指示物，防止了 ${amount} 點戰鬥傷害！`,
        found.player.id
      );
      return;
    }
    let finalDmg = amount;
    if (found.card.preventDamage > 0) {
      const absorbed = Math.min(found.card.preventDamage, finalDmg);
      found.card.preventDamage -= absorbed;
      finalDmg -= absorbed;
      this.addLog(
        state,
        `${found.card.name} prevented ${absorbed} damage!`,
        `${found.card.nameZh} 防止了 ${absorbed} 點傷害！`,
        found.player.id
      );
    }
    if (finalDmg > 0) {
      found.card.damage += finalDmg;
      found.card.damagedSinceLastTurn = true;
      this.addLog(
        state,
        `${sourceName} dealt ${finalDmg} damage to ${found.card.name}.`,
        `${sourceName} 對 ${found.card.nameZh} 造成了 ${finalDmg} 點傷害。`,
        found.player.id
      );
      // Fabled Ruby Fatestone: "[Guo Jia Bonus] Whenever non-combat damage is dealt to one or more units by a fire element source you control, put a quest counter on your champion."
      if (!isCombatDamage) {
        for (const pid of state.playerOrder) {
          const pl = state.players[pid];
          if (!pl?.field.some((f) => f.slug === 'fabled-ruby-fatestone')) continue;
          const ch = pl.field.find((c) => c.instanceId === pl.championInstanceId);
          if (!ch || !/Guo Jia/i.test(ch.name)) continue;
          const isFireSrc =
            /fabled ruby|fire|flame|blaze|ember|cinder|burn|lava|coiled|unrelenting|combustible/i.test(sourceName) ||
            pl.field.some((f) => f.name === sourceName && f.elements.includes('FIRE')) ||
            pl.graveyard.some((f) => f.name === sourceName && f.elements.includes('FIRE'));
          if (isFireSrc) {
            ch.counters['quest'] = (ch.counters['quest'] ?? 0) + 1;
            this.addLog(
              state,
              `Fabled Ruby Fatestone: non-combat fire damage -> +1 quest counter on ${ch.name}.`,
              `Fabled Ruby Fatestone 觸發：火屬性非戰鬥傷害，在 ${ch.nameZh} 身上放置 1 個 quest 指示物！`,
              pid
            );
          }
        }
      }
      this.checkStateBasedActions(state);
    }
  }

  static buffUnit(state: GameState, targetInstanceId: string, powerDelta: number, lifeDelta: number): void {
    const found = this.findCardAnywhere(state, targetInstanceId);
    if (!found || found.zone !== 'field') return;
    found.card.powerMod += powerDelta;
    found.card.lifeMod += lifeDelta;
    this.addLog(
      state,
      `${found.card.name} gained ${powerDelta >= 0 ? '+' : ''}${powerDelta} power / ${lifeDelta >= 0 ? '+' : ''}${lifeDelta} life.`,
      `${found.card.nameZh} 獲得了 ${powerDelta >= 0 ? '+' : ''}${powerDelta} 攻擊力 / ${lifeDelta >= 0 ? '+' : ''}${lifeDelta} 生命值。`,
      found.player.id
    );
  }

  static healUnit(state: GameState, targetInstanceId: string, amount: number): void {
    const found = this.findCardAnywhere(state, targetInstanceId);
    if (!found || found.zone !== 'field') return;
    if (
      found.player.cannotRecoverUntilTurn !== undefined &&
      found.player.cannotRecoverUntilTurn >= state.turnNumber
    ) {
      this.addLog(
        state,
        `${found.player.name} cannot recover until end of turn.`,
        `${found.player.name} 本回合受到無法回復效果影響，未回復生命。`,
        found.player.id
      );
      return;
    }
    found.card.damage = Math.max(0, found.card.damage - amount);
    this.addLog(
      state,
      `${found.card.name} recovered ${amount} damage.`,
      `${found.card.nameZh} 回復了 ${amount} 點生命。`,
      found.player.id
    );
  }

  static checkStateBasedActions(state: GameState): void {
    for (const pid of state.playerOrder) {
      const player = state.players[pid];
      const deadAllies: CardInstance[] = [];

      // Official Uniqueness Rule (SBA): A player may only control 1 UNIQUE object of a given name on the field at a time!
      const uniqueSeen = new Map<string, CardInstance[]>();
      for (const card of player.field) {
        if (card.types.includes('UNIQUE') && !card.types.includes('CHAMPION')) {
          const key = card.name.toLowerCase();
          const list = uniqueSeen.get(key) ?? [];
          list.push(card);
          uniqueSeen.set(key, list);
        }
      }
      for (const [, copies] of uniqueSeen.entries()) {
        if (copies.length > 1) {
          // Keep the newest copy; sacrifice older duplicate(s) per Uniqueness SBA
          for (let i = 0; i < copies.length - 1; i++) {
            const dup = copies[i];
            if (!hasKeyword(dup, 'Immortality')) {
              this.addLog(
                state,
                `Uniqueness Rule (SBA): ${player.name} controls duplicate UNIQUE "${dup.name}" -> older copy sacrificed!`,
                `唯一性規則（UNIQUE SBA）：${player.name} 場上重複控制「${dup.nameZh}」，較早的同名唯一物件已送入墓地！`,
                pid
              );
              this.moveUnitToZone(state, dup.instanceId, 'graveyard', true);
            }
          }
        }
      }

      for (const card of player.field) {
        const isImmortal =
          hasKeyword(card, 'Immortality') ||
          (card.grantedImmortalityUntilTurn !== undefined && card.grantedImmortalityUntilTurn >= state.turnNumber);
        if (isImmortal) continue; // Immortality: cannot die from <= 0 life or go to graveyard
        // Official Weapon Durability SBA: Weapon with 0 durability is destroyed
        if (
          card.types.includes('WEAPON') &&
          card.durability !== null &&
          card.durability > 0 &&
          card.counters['durability'] !== undefined &&
          card.counters['durability'] <= 0
        ) {
          deadAllies.push(card);
          continue;
        }
        const linkLifeBonus = getLinkedBuffs(player, card).lifeDelta;
        // Official Inherited Effect: Curse cards in champion's lineage with "This object gets -N [LIFE]" (e.g. Malevolent Vow -2, Profane Bindings -5, Sinistre Stab -3)
        let lineageLifeDelta = 0;
        if (card.types.includes('CHAMPION') && card.lineageCards?.length) {
          for (const lc of card.lineageCards) {
            const lm = (lc.effect ?? '').replace(/\*\*/g, '').match(/Inherited Effect[\s\S]{0,30}This object gets -(\d+)\s*\[?LIFE\]?/i);
            if (lm) lineageLifeDelta -= parseInt(lm[1], 10);
          }
        }
        const totalLife = (card.life ?? 0) + card.lifeMod + linkLifeBonus + lineageLifeDelta;
        if (card.types.includes('CHAMPION')) {
          if (totalLife > 0 && card.damage >= totalLife) {
            // Lu Bu, Indomitable Titan: "[Diao Chan Bonus] If your champion would die with exactly 32 damage counters, banish them, transform Lu Bu, and destroy all other objects you control instead."
            const luBu =
              card.damage === 32 && /Diao Chan/i.test(card.name)
                ? player.field.find((f) => f.slug === 'lu-bu-indomitable-titan')
                : undefined;
            if (luBu) {
              const cIdx = player.field.indexOf(card);
              if (cIdx >= 0) {
                player.field.splice(cIdx, 1);
                card.zone = 'banishment';
                player.banishment.push(card);
              }
              for (const other of [...player.field]) {
                if (other.instanceId !== luBu.instanceId) {
                  this.moveUnitToZone(state, other.instanceId, 'graveyard', false);
                }
              }
              this.transformCard(state, luBu.instanceId, true);
              player.championInstanceId = luBu.instanceId;
              this.addLog(
                state,
                'Lu Bu, Indomitable Titan (Diao Chan Bonus): 32 damage replacement triggered -> transformed into Lu Bu, Wrath Incarnate!',
                '呂布（貂蟬加成）：勇者剛好承受 32 點傷害，替代放逐勇者並轉化翻面為 Lu Bu, Wrath Incarnate！',
                pid
              );
              continue;
            }
            player.lost = true;
            const other = state.playerOrder.find((id) => id !== pid) ?? null;
            state.winnerId = other;
            this.addLog(
              state,
              `${player.name}'s Champion (${card.name}) was defeated!`,
              `${player.name} 的英雄（${card.nameZh}）陣亡！遊戲結束！`,
              pid
            );
          }
        } else if (totalLife > 0 && card.damage >= totalLife) {
          // Official Keyword #62: Link Shield replacement ("remove all temporary damage from linked object and destroy Link Shield instead")
          const shield = player.field.find(
            (f) => f.linkedToInstanceId === card.instanceId && hasLinkShield(f, player) && !deadAllies.includes(f)
          );
          if (shield) {
            card.damage = 0;
            deadAllies.push(shield);
            this.addLog(
              state,
              `Link Shield (${shield.name}) saved ${card.name} and was destroyed instead!`,
              `連結護盾（${shield.nameZh}）替 ${card.nameZh} 承受致死傷害並清除暫時傷害，改為摧毀自身！`,
              pid
            );
          } else {
            deadAllies.push(card);
          }
        }
      }

      // Official Keyword #61: Broken Link SBA (If linked target is no longer on the field, sacrifice/destroy linked object!)
      for (const card of player.field) {
        if (card.linkedToInstanceId && !deadAllies.includes(card)) {
          const targetStillOnField = state.playerOrder.some((p) =>
            state.players[p].field.some((u) => u.instanceId === card.linkedToInstanceId && !deadAllies.includes(u))
          );
          if (!targetStillOnField) {
            deadAllies.push(card);
            this.addLog(
              state,
              `Link broken: ${card.name} leaves the field.`,
              `連結斷開：${card.nameZh} 因連結目標離場而送入墓地！`,
              pid
            );
          }
        }
      }

      for (const ally of deadAllies) {
        const idx = player.field.findIndex((c) => c.instanceId === ally.instanceId);
        if (idx >= 0) {
          player.field.splice(idx, 1);
          const hasPreserve = hasKeyword(ally, 'Preserve');
          const destZone: ZoneName = ally.ephemeral
            ? 'banishment'
            : hasPreserve
              ? 'materialDeck'
              : 'graveyard';
          ally.zone = destZone;
          if (destZone === 'materialDeck' && hasPreserve) {
            ally.preserved = true;
          }
          ally.ephemeral = false;
          ally.damage = 0;
          ally.powerMod = 0;
          ally.lifeMod = 0;
          ally.rested = false;
          ally.distant = false;
          ally.fostered = false;
          player[destZone].push(ally);
          this.addLog(
            state,
            `${ally.name} was destroyed and sent to ${
              destZone === 'banishment'
                ? 'Banishment (Ephemeral)'
                : destZone === 'materialDeck'
                  ? 'Material Deck (Preserved)'
                  : 'Graveyard'
            }.`,
            `${ally.nameZh} 被摧毀並進入${
              destZone === 'banishment'
                ? '放逐區（Ephemeral）'
                : destZone === 'materialDeck'
                  ? '物質牌組（Preserved 保存）'
                  : '墓地'
            }。`,
            pid
          );
          // Official On Death / On Destroy / On Leave / On Banish triggers
          const deathMatch = (ally.effect ?? '').match(/(?:On Death|On Destroy)\s*:\s*([^\n]+)/i);
          if (deathMatch && destZone === 'graveyard') {
            this.resolveTriggerClause(state, ally, pid, deathMatch[1], 'On Death');
          }
          // Companion Fatestone: "Whenever a Fatebound ally you control dies, you may transform CARDNAME."
          if (destZone === 'graveyard' && ally.types.includes('ALLY') && ally.subtypes.includes('FATEBOUND')) {
            const comp = player.field.find((f) => f.slug === 'companion-fatestone');
            if (comp) {
              this.openChoice(
                state,
                pid,
                'you-may-transform',
                'Companion Fatestone',
                `Fatebound 盟友「${ally.nameZh}」死亡！是否將 Companion Fatestone 轉化翻面為 Fatebound Caracal？`,
                [
                  { id: 'yes', label: '是，轉化翻面為 Fatebound Caracal' },
                  { id: 'no', label: '否，保持現狀' },
                ],
                { sourceInstanceId: comp.instanceId }
              );
            }
          }
          const leaveMatch = (ally.effect ?? '').match(/On Leave\s*:\s*([^\n]+)/i);
          if (leaveMatch) {
            this.resolveTriggerClause(state, ally, pid, leaveMatch[1], 'On Leave');
          }
          if (destZone === 'banishment') {
            const banishMatch = (ally.effect ?? '').match(/On Banish\s*:\s*([^\n]+)/i);
            if (banishMatch) {
              this.resolveTriggerClause(state, ally, pid, banishMatch[1], 'On Banish');
            }
          }
        }
      }
    }
  }

  static resolveTriggerClause(
    state: GameState,
    source: CardInstance,
    controllerId: string,
    clause: string,
    label: string,
    targetIds: string[] = []
  ): void {
    const dummyItem: StackItem = {
      id: uuid(),
      sourceInstanceId: source.instanceId,
      slug: source.slug,
      name: `${source.name} (${label})`,
      nameZh: `${source.nameZh}（${label}）`,
      controllerId,
      kind: 'TRIGGER',
      targetIds,
      description: `${source.name} triggers ${label}`,
      descriptionZh: `${source.nameZh} 觸發 ${label}`,
    };
    resolveEffectClause(clause, this.makeEffectContext(state, source, dummyItem, controllerId));
  }

  static restUnit(state: GameState, targetInstanceId: string, rested: boolean): void {
    const found = this.findCardAnywhere(state, targetInstanceId);
    if (!found || found.zone !== 'field') return;
    found.card.rested = rested;
    this.addLog(
      state,
      `${found.card.name} is now ${rested ? 'rested' : 'awake'}.`,
      `${found.card.nameZh} 已${rested ? '橫置' : '甦醒'}。`,
      found.player.id
    );
  }

  static moveUnitToZone(
    state: GameState,
    targetInstanceId: string,
    toZone: 'graveyard' | 'banishment' | 'hand' | 'memory',
    isSacrifice = false
  ): void {
    const found = this.findCardAnywhere(state, targetInstanceId);
    if (!found) return;
    // Official GA Rule: Champions cannot be destroyed, banished, or returned to hand/memory from the field
    if (found.card.types.includes('CHAMPION')) return;
    // Official GA Rule: Immortality objects cannot be destroyed, sacrificed, or sent to Graveyard from the field
    const isImmortal =
      hasKeyword(found.card, 'Immortality') ||
      (found.card.grantedImmortalityUntilTurn !== undefined && found.card.grantedImmortalityUntilTurn >= state.turnNumber);
    if (toZone === 'graveyard' && found.zone === 'field' && isImmortal) return;
    // Official Keyword #62: Link Shield replacement on destroy or sacrifice
    if (toZone === 'graveyard' && found.zone === 'field') {
      const shield = found.player.field.find(
        (f) => f.linkedToInstanceId === found.card.instanceId && hasLinkShield(f, found.player)
      );
      if (shield) {
        found.card.damage = 0;
        this.addLog(
          state,
          `Link Shield (${shield.name}) prevented destruction/sacrifice of ${found.card.name}!`,
          `連結護盾（${shield.nameZh}）保護了 ${found.card.nameZh} 免於摧毀／犧牲，改為摧毀自身！`,
          found.player.id
        );
        this.moveUnitToZone(state, shield.instanceId, 'graveyard', false);
        return;
      }
    }
    const wasOnField = found.zone === 'field';
    // Official GA Rule: If an ephemeral object would leave the field, banish it instead
    let finalZone: ZoneName = wasOnField && found.card.ephemeral ? 'banishment' : toZone;
    // Official Preserve ruling: When a Preserve object is destroyed from field, put into material deck Preserved
    if (finalZone === 'graveyard' && wasOnField && !isSacrifice && hasKeyword(found.card, 'Preserve')) {
      finalZone = 'materialDeck';
      found.card.preserved = true;
    }
    // Official Renewable ruling: If a Renewable object would be banished from field, put it into owner's Material Deck instead
    if (finalZone === 'banishment' && wasOnField && hasKeyword(found.card, 'Renewable')) {
      finalZone = 'materialDeck';
    }
    found.player[found.zone].splice(found.index, 1);
    found.card.zone = finalZone;
    found.card.ephemeral = false;
    found.card.rested = false;
    found.card.distant = false;
    found.card.fostered = false;
    found.card.damage = 0;
    found.card.powerMod = 0;
    found.player[finalZone].push(found.card);
    this.addLog(
      state,
      `${found.card.name} moved to ${finalZone}.`,
      `${found.card.nameZh} 移動至 ${finalZone}${finalZone === 'banishment' && toZone !== 'banishment' ? '（Ephemeral 替代放逐）' : found.card.preserved && finalZone === 'materialDeck' ? '（Preserve 保存）' : ''}。`,
      found.player.id
    );
    // Official Keyword #6, #7, #8: On Leave / On Sacrifice / On Banish triggers
    if (wasOnField) {
      const leaveMatch = (found.card.effect ?? '').match(/On Leave\s*:\s*([^\n]+)/i);
      if (leaveMatch) {
        this.resolveTriggerClause(state, found.card, found.player.id, leaveMatch[1], 'On Leave');
      }
      if (isSacrifice) {
        const sacMatch = (found.card.effect ?? '').match(/On Sacrifice\s*:\s*([^\n]+)/i);
        if (sacMatch) {
          this.resolveTriggerClause(state, found.card, found.player.id, sacMatch[1], 'On Sacrifice');
        }
      }
    }
    if (finalZone === 'banishment') {
      const banishMatch = (found.card.effect ?? '').match(/On Banish\s*:\s*([^\n]+)/i);
      if (banishMatch) {
        this.resolveTriggerClause(state, found.card, found.player.id, banishMatch[1], 'On Banish');
      }
    }
  }

  static payCosts(
    state: GameState,
    playerId: string,
    handCostIds: string[],
    floatingGraveyardIds: string[],
    requiredCost: number,
    reservableIds: string[] = [],
    kindleLimit = 0
  ): { ok: boolean; error?: string } {
    const player = state.players[playerId];
    if (!player) return { ok: false, error: 'Player not found' };

    const totalProvided = handCostIds.length + floatingGraveyardIds.length + reservableIds.length;
    if (totalProvided < requiredCost) {
      return {
        ok: false,
        error: `需要支付 ${requiredCost} 點費用，目前僅選擇了 ${totalProvided} 點。`,
      };
    }
    if (totalProvided > requiredCost) {
      return {
        ok: false,
        error: `只需支付 ${requiredCost} 點費用，不能多付（目前選了 ${totalProvided} 點）！`,
      };
    }

    // Validate hand cards
    for (const id of handCostIds) {
      if (!player.hand.some((c) => c.instanceId === id)) {
        return { ok: false, error: 'Invalid hand card selected for cost.' };
      }
    }

    // Validate graveyard cost cards (Kindle N allows banishing up to N FIRE cards from graveyard for Reserve cost!)
    if (floatingGraveyardIds.length > 0) {
      const censerActive = state.playerOrder.some((pid) =>
        state.players[pid].field.some((f) => f.slug === 'censer-of-restful-peace')
      );
      if (kindleLimit > 0) {
        if (floatingGraveyardIds.length > kindleLimit) {
          return { ok: false, error: `Kindle ${kindleLimit} 至多從墓地放逐 ${kindleLimit} 張火屬性牌！` };
        }
        for (const id of floatingGraveyardIds) {
          const card = player.graveyard.find((c) => c.instanceId === id);
          if (!card || !card.elements.some((e) => e.toUpperCase() === 'FIRE')) {
            return { ok: false, error: 'Kindle 只能放逐墓地中的火屬性（FIRE）牌！' };
          }
        }
      } else {
        for (const id of floatingGraveyardIds) {
          if (censerActive) {
            return { ok: false, error: '場上有「Censer of Restful Peace」，墓地所有卡牌失去全部異能，無法使用 Floating Memory！' };
          }
          const card = player.graveyard.find((c) => c.instanceId === id);
          if (!card || !hasKeyword(card, 'Floating Memory')) {
            return { ok: false, error: 'Selected graveyard card does not have Floating Memory.' };
          }
        }
      }
    }

    // Validate Reservable field objects (using official hasEffectiveReservable)
    for (const id of reservableIds) {
      const obj = player.field.find((c) => c.instanceId === id);
      if (!obj || obj.rested || !hasEffectiveReservable(player, obj)) {
        return { ok: false, error: '選擇的場上物件必須處於甦醒狀態且擁有「Reservable」！' };
      }
    }

    // Rest Reservable objects
    for (const id of reservableIds) {
      const obj = player.field.find((c) => c.instanceId === id);
      if (obj) {
        obj.rested = true;
        this.addLog(
          state,
          `${player.name} rested ${obj.name} (Reservable) to pay 1 reserve cost.`,
          `${player.name} 橫置了 ${obj.nameZh}（Reservable）支付 1 點儲備費用。`,
          playerId
        );
        // Fractal of Duplication: "Whenever CARDNAME becomes rested, summon a token copy of it rested."
        if (obj.slug === 'fractal-of-duplication') {
          const dup: CardInstance = {
            ...obj,
            instanceId: uuid(),
            types: ['TOKEN', ...obj.types.filter((t) => t !== 'TOKEN')],
            rested: true,
            counters: {},
          };
          player.field.push(dup);
          this.addLog(
            state,
            'Fractal of Duplication became rested -> summoned a rested token copy!',
            'Fractal of Duplication 橫置觸發：召喚了 1 個橫置的複製品衍生物！',
            playerId
          );
          this.triggerOnObjectEntered(state, playerId, dup);
        }
      }
    }

    // Move hand cards to Memory
    for (const id of handCostIds) {
      const idx = player.hand.findIndex((c) => c.instanceId === id);
      if (idx >= 0) {
        const [card] = player.hand.splice(idx, 1);
        card.zone = 'memory';
        player.memory.push(card);
      }
    }

    // Banish Floating Memory cards from Graveyard
    for (const id of floatingGraveyardIds) {
      const idx = player.graveyard.findIndex((c) => c.instanceId === id);
      if (idx >= 0) {
        const [card] = player.graveyard.splice(idx, 1);
        card.zone = 'banishment';
        player.banishment.push(card);
        // Pelagic Fatestone: "[Guo Jia Bonus] Whenever this card is banished from your graveyard to pay for a memory cost, put it onto the field transformed."
        if (card.slug === 'pelagic-fatestone') {
          const champ = player.field.find((c) => c.instanceId === player.championInstanceId);
          if (champ && /Guo Jia/i.test(champ.name)) {
            const bIdx = player.banishment.indexOf(card);
            if (bIdx >= 0) player.banishment.splice(bIdx, 1);
            card.zone = 'field';
            card.rested = false;
            player.field.push(card);
            this.transformCard(state, card.instanceId, true);
            this.triggerOnObjectEntered(state, playerId, card);
          }
        }
      }
    }

    return { ok: true };
  }

  /**
   * Official Grand Archive Memory Cost rule (Materializing):
   * Randomly select and banish X cards from the player's Memory zone simultaneously
   * (after any Floating Memory cards from Graveyard are banished).
   */
  static payMemoryCost(
    state: GameState,
    playerId: string,
    requiredCost: number,
    floatingGraveyardIds: string[] = []
  ): { ok: boolean; error?: string } {
    const player = state.players[playerId];
    if (!player) return { ok: false, error: 'Player not found' };

    const censerActive = state.playerOrder.some((pid) =>
      state.players[pid].field.some((f) => f.slug === 'censer-of-restful-peace')
    );
    for (const id of floatingGraveyardIds) {
      if (censerActive) {
        return { ok: false, error: '場上有「Censer of Restful Peace」，墓地所有卡牌失去全部異能，無法使用 Floating Memory！' };
      }
      const card = player.graveyard.find((c) => c.instanceId === id);
      if (!card || !hasKeyword(card, 'Floating Memory')) {
        return { ok: false, error: 'Selected graveyard card does not have Floating Memory.' };
      }
    }

    const remaining = Math.max(0, requiredCost - floatingGraveyardIds.length);
    if (player.memory.length < remaining) {
      return {
        ok: false,
        error: `記憶區卡牌不足！需要從記憶區隨機放逐 ${remaining} 張牌，但目前記憶區僅有 ${player.memory.length} 張。`,
      };
    }

    // Banish Floating Memory cards from Graveyard
    for (const id of floatingGraveyardIds) {
      const idx = player.graveyard.findIndex((c) => c.instanceId === id);
      if (idx >= 0) {
        const [card] = player.graveyard.splice(idx, 1);
        card.zone = 'banishment';
        player.banishment.push(card);
        // Pelagic Fatestone: "[Guo Jia Bonus] Whenever this card is banished from your graveyard to pay for a memory cost, put it onto the field transformed."
        if (card.slug === 'pelagic-fatestone') {
          const champ = player.field.find((c) => c.instanceId === player.championInstanceId);
          if (champ && /Guo Jia/i.test(champ.name)) {
            const bIdx = player.banishment.indexOf(card);
            if (bIdx >= 0) player.banishment.splice(bIdx, 1);
            card.zone = 'field';
            card.rested = false;
            player.field.push(card);
            this.transformCard(state, card.instanceId, true);
            this.triggerOnObjectEntered(state, playerId, card);
          }
        }
      }
    }

    // Randomly select and banish `remaining` cards from Memory via banishFromMemory
    const randIndices: number[] = [];
    const pool = Array.from({ length: player.memory.length }, (_, i) => i);
    for (let i = 0; i < remaining && pool.length > 0; i++) {
      const pick = Math.floor(Math.random() * pool.length);
      randIndices.push(pool.splice(pick, 1)[0]);
    }
    const banished = this.banishFromMemory(state, playerId, randIndices);
    const banishedNames = banished.map((c) => c.nameZh || c.name);

    if (banishedNames.length > 0) {
      this.addLog(
        state,
        `${player.name} randomly banished ${banishedNames.length} card(s) from Memory.`,
        `${player.name} 從記憶區隨機放逐了 ${banishedNames.length} 張牌（${banishedNames.join('、')}）支付 Memory 費用。`,
        playerId
      );
    }

    return { ok: true };
  }

  static playCard(
    state: GameState,
    playerId: string,
    cardInstanceId: string,
    handCostIds: string[] = [],
    floatingGraveyardIds: string[] = [],
    targetIds: string[] = [],
    reservableIds: string[] = [],
    brewSacrificeIds: string[] = []
  ): { ok: boolean; error?: string } {
    if (state.winnerId) return { ok: false, error: 'Game is already finished.' };
    if (state.priorityPlayerId !== playerId) {
      return { ok: false, error: '目前不是你的響應時機 (Opportunity)。' };
    }
    const topStack = state.stack[state.stack.length - 1];
    if (topStack?.cardSnapshot && hasKeyword(topStack.cardSnapshot, 'Interdiction')) {
      return { ok: false, error: '堆疊頂端卡牌具有「Interdiction」，所有玩家無法回應！請讓過結算。' };
    }

    const player = state.players[playerId];
    let fromZone: 'hand' | 'banishment' | 'graveyard' = 'hand';
    let ephemerateCost: number | null = null;
    let cardIdx = player.hand.findIndex((c) => c.instanceId === cardInstanceId);
    if (cardIdx < 0) {
      cardIdx = player.banishment.findIndex((c) => c.instanceId === cardInstanceId && c.playableFromBanishment);
      if (cardIdx >= 0) fromZone = 'banishment';
    }
    if (cardIdx < 0) {
      const gyIdx = player.graveyard.findIndex((c) => c.instanceId === cardInstanceId);
      if (gyIdx >= 0) {
        const epCost = getEphemerateCost(player, player.graveyard[gyIdx]);
        if (epCost !== null) {
          cardIdx = gyIdx;
          fromZone = 'graveyard';
          ephemerateCost = epCost;
        }
      }
    }
    if (cardIdx < 0) return { ok: false, error: 'Card not in hand.' };

    const card = player[fromZone][cardIdx];

    // Check Dream Fairy / opposing name-lock effects
    for (const pid of state.playerOrder) {
      if (pid === playerId) continue;
      const locker = state.players[pid]?.field.find((f) => f.lockedCardName === card.name);
      if (locker) {
        return {
          ok: false,
          error: `對手場上的「${locker.nameZh || locker.name}」封鎖了「${card.nameZh || card.name}」，目前無法使用！`,
        };
      }
    }

    const elCheck = hasEnabledElements(player, card);
    if (!elCheck.ok) {
      return {
        ok: false,
        error: `元素條件未滿足：需要 ${elCheck.missing.join(' / ')} 屬性（請先透過英雄升級或領域啟用對應元素）。`,
      };
    }
    const isSlow = !card.speed && !hasKeyword(card, 'Fast Activation');
    if (isSlow) {
      if (state.activePlayerId !== playerId || state.phase !== 'MAIN' || state.stack.length > 0) {
        return {
          ok: false,
          error: 'Slow 卡牌只能在自己回合的 Main Phase 且堆疊為空時使用。',
        };
      }
    }

    // Official Class Locked & Level Locked N checks
    if (hasKeyword(card, 'Class Locked')) {
      const champ = player.field.find((c) => c.instanceId === player.championInstanceId);
      const matches = champ && card.classes.some((cls) => champ.classes.includes(cls));
      if (!matches) {
        return { ok: false, error: `此卡具有「Class Locked」，英雄職業需符合 ${card.classes.join('/')} 才能使用！` };
      }
    }
    const levelLockedMatch = (card.effect ?? '').match(/Level Locked (\d+)/i);
    if (levelLockedMatch) {
      const reqLv = parseInt(levelLockedMatch[1], 10);
      const champ = player.field.find((c) => c.instanceId === player.championInstanceId);
      if ((champ?.level ?? 0) < reqLv) {
        return { ok: false, error: `此卡具有「Level Locked ${reqLv}」，英雄需達到 Lv.${reqLv} 才能使用！` };
      }
    }

    const reserveCost =
      fromZone === 'graveyard' && ephemerateCost !== null
        ? ephemerateCost
        : calculateEffectiveCost(player, card, 'PLAY_CARD', state);
    if (handCostIds.includes(cardInstanceId)) {
      return { ok: false, error: 'Cannot use the card being played to pay its own cost.' };
    }

    // Official Delevel additional cost check (e.g. Innervate Agility / Fury / Knowledge)
    const needsDelevelCost = /As an additional cost to activate this card,\s*\*?\*?delevel\*?\*? your champion/i.test(
      card.effect ?? ''
    );
    if (needsDelevelCost) {
      const champ = player.field.find((c) => c.instanceId === player.championInstanceId);
      if (!champ || !champ.lineageCards || champ.lineageCards.length <= 1) {
        return { ok: false, error: '此卡額外費用需要將英雄降級（Delevel），目前英雄無法降級（至少需 Lv.1）！' };
      }
    }

    // Official ATTACK card & Command rules: Slow speed, cannot play on Turn 1, rests Champion (or Command Ally) as additional cost!
    let attackAttacker: CardInstance | undefined;
    if (card.types.includes('ATTACK')) {
      if (state.turnNumber === 1) {
        return { ok: false, error: '依官方規則，先攻玩家於第 1 回合不可使用攻擊（Attack）牌發動攻擊！' };
      }
      const cmdMatch = (card.effect ?? '').replace(/\*\*/g, '').match(/\bCommand(?:\s+(\w+))?\b/i);
      if (cmdMatch) {
        const reqSub = cmdMatch[1]?.toUpperCase();
        attackAttacker = player.field.find(
          (u) =>
            u.types.includes('ALLY') &&
            !u.rested &&
            this.checkPrideObeys(player, u).ok &&
            (!reqSub || reqSub === 'CARD' || u.subtypes.includes(reqSub) || u.classes.includes(reqSub))
        );
        if (!attackAttacker) {
          return {
            ok: false,
            error: `此 Command 攻擊牌需要橫置一名清醒的${reqSub && reqSub !== 'CARD' ? ` ${reqSub} ` : ''}盟友來執行攻擊！`,
          };
        }
      } else {
        const champ = player.field.find((c) => c.instanceId === player.championInstanceId);
        if (!champ || champ.rested) {
          return { ok: false, error: '使用攻擊（Attack）牌需要橫置處於甦醒狀態的英雄作為額外費用！' };
        }
        attackAttacker = champ;
      }
    }

    // Target validation (supports allowedTypes for Fracturize / Crystalline Mirror, subtypes for Byakko's Command, etc.)
    const targetReq = getTargetRequirement(card.effect, 'PLAY_CARD');
    const isSpellCard = card.subtypes.includes('SPELL');
    if (targetReq.needsTarget) {
      const allFieldUnits = state.playerOrder.flatMap((pid) =>
        state.players[pid].field.map((u) => ({ u, pid }))
      );
      const isValidTarget = (u: CardInstance, pid: string) => {
        if (hasEffectiveOmnishroud(u)) return false;
        if (isSpellCard && hasEffectiveSpellshroud(state, state.players[pid], u)) return false;
        if (targetReq.allowedTypes && !targetReq.allowedTypes.some((t) => u.types.includes(t))) return false;
        if (targetReq.maxMemoryCost !== undefined || targetReq.maxReserveCost !== undefined) {
          const okMem = targetReq.maxMemoryCost !== undefined && u.costMemory !== null && u.costMemory <= targetReq.maxMemoryCost;
          const okRes = targetReq.maxReserveCost !== undefined && u.costReserve !== null && u.costReserve <= targetReq.maxReserveCost;
          if (!okMem && !okRes) return false;
        }
        if (targetReq.allyOnly && !u.types.includes('ALLY')) return false;
        if (targetReq.championOnly && !u.types.includes('CHAMPION')) return false;
        if (targetReq.nonChampionOnly && u.types.includes('CHAMPION')) return false;
        if (targetReq.requiredSubtype && !u.subtypes.includes(targetReq.requiredSubtype)) return false;
        if (targetReq.controllerFilter === 'SELF' && pid !== playerId) return false;
        if (targetReq.controllerFilter === 'OPPONENT' && pid === playerId) return false;
        return true;
      };
      if (targetIds.length > 0) {
        const tf = this.findCardAnywhere(state, targetIds[0]);
        if (!tf || tf.zone !== 'field') {
          return { ok: false, error: `選擇的目標不在場上！` };
        }
        if (hasEffectiveOmnishroud(tf.card)) {
          return { ok: false, error: `${tf.card.nameZh} 擁有「萬象護罩 (Omnishroud)」，無法成為任何效果的目標！` };
        }
        if (isSpellCard && hasEffectiveSpellshroud(state, tf.player, tf.card)) {
          return { ok: false, error: `${tf.card.nameZh} 擁有「法術護罩 (Spellshroud)」，無法成為法術（Spell）的目標！` };
        }
        if (!isValidTarget(tf.card, tf.player.id)) {
          return { ok: false, error: `選擇的目標不符合條件（需要：${targetReq.labelZh}）！` };
        }
      } else if (targetReq.required && allFieldUnits.some(({ u, pid }) => isValidTarget(u, pid))) {
        return { ok: false, error: `此卡必須指定一個目標（${targetReq.labelZh}）！` };
      }
    }

    // Void's Cloak check: "You have spellshroud" (player cannot be targeted by Spells)
    if (isSpellCard && /\btarget opponent\b/i.test(card.effect ?? '')) {
      const oppId = state.playerOrder.find((id) => id !== playerId);
      if (oppId && state.players[oppId]?.field.some((f) => f.slug === 'voids-cloak')) {
        return { ok: false, error: '對手場上有「Void\'s Cloak」，對手玩家擁有法術護罩（Spellshroud），無法成為法術目標！' };
      }
    }

    // Official Omnishroud / Spellshroud check for any explicit targetIds (NOTE: Stealth ONLY blocks Attacks, NEVER Spells/Abilities!)
    for (const tid of targetIds) {
      const targetFound = this.findCardAnywhere(state, tid);
      if (targetFound) {
        if (hasEffectiveOmnishroud(targetFound.card)) {
          return { ok: false, error: `${targetFound.card.nameZh} 擁有「萬象護罩 (Omnishroud)」，無法成為任何效果的目標！` };
        }
        if (isSpellCard && hasEffectiveSpellshroud(state, targetFound.player, targetFound.card)) {
          return { ok: false, error: `${targetFound.card.nameZh} 擁有「法術護罩 (Spellshroud)」，無法成為法術（Spell）的目標！` };
        }
      }
    }

    // Snapshot paid hand card elements for Imbue N checks before splicing
    const paidHandCards = handCostIds
      .map((id) => player.hand.find((c) => c.instanceId === id))
      .filter((c): c is CardInstance => Boolean(c));

    // Official Keyword #25: Brew alternative cost (sacrifice listed ingredient objects instead of paying reserve cost!)
    const brewReqs = getBrewRequirements(card.effect);
    let paidViaBrew = false;
    if (brewReqs && brewSacrificeIds.length > 0) {
      const candidates = brewSacrificeIds
        .map((id) => player.field.find((f) => f.instanceId === id))
        .filter((f): f is CardInstance => Boolean(f));
      const pool = [...candidates];
      let allMatched = true;
      for (const req of brewReqs) {
        let matched = 0;
        for (let i = pool.length - 1; i >= 0 && matched < req.count; i--) {
          const obj = pool[i];
          const matchesTrait =
            obj.subtypes.some((s) => s.toUpperCase() === req.trait || s.toUpperCase().includes(req.trait)) ||
            obj.types.some((t) => t.toUpperCase() === req.trait) ||
            obj.name.toUpperCase().includes(req.trait);
          if (matchesTrait) {
            pool.splice(i, 1);
            matched++;
          }
        }
        if (matched < req.count) {
          allMatched = false;
          break;
        }
      }
      if (!allMatched) {
        return { ok: false, error: '選擇犧牲的素材不符合 Brew 釀造配方需求！' };
      }
      for (const sacObj of candidates) {
        this.moveUnitToZone(state, sacObj.instanceId, 'graveyard', true);
      }
      card.wasBrewed = true;
      paidViaBrew = true;
      this.addLog(
        state,
        `${player.name} brewed ${card.name} by sacrificing ${candidates.map((c) => c.name).join(', ')}!`,
        `${player.name} 透過 Brew 釀造犧牲 ${candidates.map((c) => c.nameZh).join('、')} 代替費用施放 ${card.nameZh}！`,
        playerId
      );
    }

    const kindleLimit = getKindleLimit(card);
    if (!paidViaBrew) {
      const payRes = this.payCosts(
        state,
        playerId,
        handCostIds,
        floatingGraveyardIds,
        reserveCost,
        reservableIds,
        kindleLimit
      );
      if (!payRes.ok) return payRes;
    }

    // Pay additional cost: Delevel + Recover 5 (Innervate Agility / Fury / Knowledge)
    if (needsDelevelCost) {
      this.delevelChampion(state, playerId);
      const recMatch = (card.effect ?? '').replace(/\*\*/g, '').match(/delevel your champion and recover (\d+)/i);
      if (recMatch && player.championInstanceId) {
        this.healUnit(state, player.championInstanceId, parseInt(recMatch[1], 10));
      }
    }

    // Pay additional cost: Rest attacker for ATTACK card
    if (attackAttacker) {
      attackAttacker.rested = true;
    }

    // Re-find card index after splicing cost cards
    const newIdx = player[fromZone].findIndex((c) => c.instanceId === cardInstanceId);
    const [played] = player[fromZone].splice(newIdx, 1);
    played.playableFromBanishment = false;
    played.ignoreElementalRequirements = false;
    if (fromZone === 'graveyard' && ephemerateCost !== null) {
      played.ephemeral = true;
    }

    // Official Imbue N check (e.g. Fractal of Rain: Imbue 2 -> at least 2 paid cards share card's element)
    const imbueMatch = (played.effect ?? '').match(/\bImbue (\d+)\b/i);
    if (imbueMatch) {
      const req = parseInt(imbueMatch[1], 10);
      const matchingPaid = paidHandCards.filter((pc) =>
        pc.elements.some((el) => played.elements.includes(el))
      ).length;
      if (matchingPaid >= req) {
        played.imbued = true;
        this.addLog(
          state,
          `${played.name} became Imbued (${matchingPaid}/${req} matching element cards)!`,
          `${played.nameZh} 成功灌注（Imbued）！（支付牌含 ${matchingPaid} 張同屬性牌）`,
          playerId
        );
      }
    }
    played.zone = 'field'; // Temporarily represented on stack, then moves to field or graveyard

    // Track played card types & subtypes this turn (for "As long as you've activated a Spell/Command/Melody card this turn")
    const hadMageActionBefore = (player.playedTypesThisTurn ?? []).includes('__MAGE_ACTION__');
    player.playedTypesThisTurn = Array.from(
      new Set([
        ...(player.playedTypesThisTurn ?? []),
        ...played.types,
        ...played.subtypes,
        ...(played.types.includes('ACTION') && played.classes.includes('MAGE') ? ['__MAGE_ACTION__'] : []),
      ])
    );
    // Inherited Effect: Rai, Archmage ("Whenever you activate your first Mage action card each turn, put an enlighten counter on your champion.")
    if (!hadMageActionBefore && played.types.includes('ACTION') && played.classes.includes('MAGE')) {
      const ch = player.field.find((c) => c.instanceId === player.championInstanceId);
      if (ch && (ch.slug === 'rai-archmage' || (ch.lineageCards ?? []).some((lc) => lc.slug === 'rai-archmage'))) {
        ch.counters['enlighten'] = (ch.counters['enlighten'] ?? 0) + 1;
        this.addLog(
          state,
          `Rai, Archmage (Inherited Effect): first Mage action this turn -> +1 enlighten counter on ${ch.name}.`,
          `Rai, Archmage【繼承效果】：本回合首次使用法師行動牌，在 ${ch.nameZh} 身上放置 1 個 enlighten 指示物！`,
          playerId
        );
      }
    }
    // Libero Shredder: "[Level 1+] Whenever you activate a Harmony or Melody card, you may rest CARDNAME. If you do, trigger each of CARDNAME's on enter abilities."
    if (played.subtypes.includes('HARMONY') || played.subtypes.includes('MELODY')) {
      const ch = player.field.find((c) => c.instanceId === player.championInstanceId);
      if ((ch?.level ?? 0) >= 1) {
        const libero = player.field.find((f) => f.slug === 'libero-shredder' && !f.rested);
        if (libero && !player.pendingChoice) {
          this.openChoice(
            state,
            playerId,
            'you-may-clause',
            'Libero Shredder',
            '你啟動了 Harmony／Melody 牌！是否橫置 Libero Shredder 並再次觸發其進場異能（摧毀目標費用≤2非進階屬性幻象）？',
            [
              { id: 'yes', label: '是，橫置並再次觸發進場異能' },
              { id: 'no', label: '否，保持甦醒' },
            ],
            {
              clause: 'You may rest CARDNAME. If you do, destroy up to one target non-advanced element phantasia you don\'t control with reserve cost 2 or less.',
              sourceInstanceId: libero.instanceId,
              targetIds: [],
            }
          );
        }
      }
    }

    const stackItem: StackItem = {
      id: uuid(),
      sourceInstanceId: played.instanceId,
      slug: played.slug,
      name: played.name,
      nameZh: played.nameZh,
      controllerId: playerId,
      kind: 'CARD',
      targetIds,
      description: `${player.name} plays ${played.name}`,
      descriptionZh: `${player.name} 打出 ${played.nameZh}`,
      cardSnapshot: played,
      payload: {
        card: played,
        ...(attackAttacker ? { attackerInstanceId: attackAttacker.instanceId } : {}),
      },
    };

    state.revealedCards = null;
    state.stack.push(stackItem);
    state.consecutivePasses = 0;
    this.addLog(state, stackItem.description, stackItem.descriptionZh, playerId);

    // Fatestone of Balance: "[Guo Jia Bonus] Whenever an opponent activates a card, if that opponent has exactly three cards in their memory, transform Fatestone of Balance."
    if (player.memory.length === 3) {
      for (const oppId of state.playerOrder) {
        if (oppId === playerId) continue;
        const oppPl = state.players[oppId];
        const oppChamp = oppPl?.field.find((c) => c.instanceId === oppPl.championInstanceId);
        if (oppChamp && /Guo Jia/i.test(oppChamp.name)) {
          for (const fb of [...oppPl.field]) {
            if (fb.slug === 'fatestone-of-balance') {
              this.transformCard(state, fb.instanceId, false);
            }
          }
        }
      }
    }

    // Official Keyword #27: Prepare N optional additional cost
    const prepMatch = (played.effect ?? '').replace(/\*\*/g, '').match(/\bPrepare (\d+)\b/i);
    if (prepMatch) {
      const reqPrep = parseInt(prepMatch[1], 10);
      const champ = player.field.find((c) => c.instanceId === player.championInstanceId);
      if (champ && (champ.counters['preparation'] ?? 0) >= reqPrep) {
        this.openChoice(
          state,
          playerId,
          'prepare-choice',
          played.nameZh || played.name,
          `【Prepare ${reqPrep}】是否從英雄移除 ${reqPrep} 個準備指示物（目前 ${champ.counters['preparation']} 個），使 ${played.nameZh} 成為「已準備 (Prepared)」？`,
          [
            { id: 'yes', label: `是，移除 ${reqPrep} 個準備指示物（Prepared）` },
            { id: 'no', label: '否，不移除指示物' },
          ],
          { stackId: stackItem.id, prepareCost: reqPrep }
        );
      }
    }
    return { ok: true };
  }

  static materializeCard(
    state: GameState,
    playerId: string,
    cardInstanceId: string,
    _handCostIds: string[] = [],
    floatingGraveyardIds: string[] = []
  ): { ok: boolean; error?: string } {
    if (state.winnerId) return { ok: false, error: 'Game is already finished.' };
    const player = state.players[playerId];
    const hasTriggeredMat = player.pendingMaterialize > 0;
    const isNormalMatPhase = state.activePlayerId === playerId && state.phase === 'MATERIALIZE';

    const matIdx = player.materialDeck.findIndex((c) => c.instanceId === cardInstanceId);
    if (matIdx < 0) return { ok: false, error: 'Card not in Material Deck.' };

    const card = player.materialDeck[matIdx];

    // Check if card can be activated from Material Deck during Main Phase (e.g. Lost Providence -> enters ephemeral)
    const canActivateFromMat = /activate this card from your material deck/i.test(card.effect ?? '');
    const isActivatingFromMat =
      canActivateFromMat &&
      !isNormalMatPhase &&
      !hasTriggeredMat &&
      state.activePlayerId === playerId &&
      state.phase === 'MAIN' &&
      state.stack.length === 0;

    if (!hasTriggeredMat && !isNormalMatPhase && !isActivatingFromMat) {
      return { ok: false, error: '只能在自己回合的 Materialize Phase（或效果觸發時）進行物質化。' };
    }
    if (!hasTriggeredMat && !isActivatingFromMat && player.materializedThisTurn) {
      return { ok: false, error: '本回合已經進行過物質化。' };
    }

    // Official Keyword #63: Preserved card in Material Deck may be returned to hand instead of materializing!
    if (card.preserved && (isNormalMatPhase || hasTriggeredMat)) {
      const [ret] = player.materialDeck.splice(matIdx, 1);
      ret.preserved = false;
      ret.zone = 'hand';
      player.hand.push(ret);
      if (hasTriggeredMat) {
        player.pendingMaterialize -= 1;
      } else {
        player.materializedThisTurn = true;
      }
      this.addLog(
        state,
        `${player.name} returned Preserved card ${ret.name} from Material Deck to hand (instead of materializing).`,
        `${player.name} 將已保存（Preserved）的 ${ret.nameZh} 從物質牌組拿回手牌（替代本回合物質化）！`,
        playerId
      );
      return { ok: true };
    }

    // Elemental requirements check (Champions themselves are exempt because leveling up is how you enable new elements!)
    if (!card.types.includes('CHAMPION')) {
      const elCheck = hasEnabledElements(player, card);
      if (!elCheck.ok) {
        return {
          ok: false,
          error: `元素條件未滿足：需要 ${elCheck.missing.join(' / ')} 屬性（例如：EXALTED 需先將英雄升至 Lv.3 啟用進階元素）。`,
        };
      }
    }

    // Official Lineage check for Champions (Level +1 AND Lineage Character Name match!)
    if (card.types.includes('CHAMPION')) {
      const currentChamp = player.field.find((c) => c.instanceId === player.championInstanceId);
      const currentLevel = currentChamp?.level ?? 0;
      const targetLevel = card.level ?? 1;
      if (targetLevel !== currentLevel + 1) {
        return {
          ok: false,
          error: `英雄升級需依序進行（目前 Lv.${currentLevel}，無法直接物質化 Lv.${targetLevel}）。`,
        };
      }
      if (currentChamp) {
        // Check Flawless Spirit of Mordred restriction
        if (currentChamp.slug === 'flawless-spirit-of-mordred' && !/Mordred/i.test(card.name)) {
          return { ok: false, error: 'Flawless Spirit of Mordred 只能升級為 Mordred 系列勇者！' };
        }
        // Check "<Name> Lineage" on Lv.2+ Champions
        const linMatch = (card.effect ?? '').replace(/\*\*/g, '').match(/^([A-Za-z' ]+?)\s+Lineage\b/im);
        if (linMatch && currentLevel >= 1) {
          const reqName = linMatch[1].trim();
          const hasLineageName = (currentChamp.lineage ?? [currentChamp.name]).some((n) =>
            new RegExp(reqName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i').test(n)
          );
          if (!hasLineageName) {
            return {
              ok: false,
              error: `血脈（Lineage）不符：${card.nameZh} 需要從「${reqName}」系列的前一階勇者升級！`,
            };
          }
        }
      }
    }

    state.revealedCards = null;
    const memoryCost = calculateEffectiveCost(player, card, 'MATERIALIZE', state);
    const payRes = this.payMemoryCost(state, playerId, memoryCost, floatingGraveyardIds);
    if (!payRes.ok) return payRes;

    // Craggy Fatestone: "Whenever an opponent materializes a card with memory cost 0, put a buff counter on Craggy Fatestone."
    if ((card.costMemory ?? 0) === 0) {
      for (const oppId of state.playerOrder) {
        if (oppId === playerId) continue;
        for (const cf of state.players[oppId].field) {
          if (cf.slug === 'craggy-fatestone') {
            cf.counters['buff'] = (cf.counters['buff'] ?? 0) + 1;
            this.addLog(
              state,
              `Craggy Fatestone: opponent materialized a 0-memory card -> +1 buff counter (${cf.counters['buff']}).`,
              `Craggy Fatestone 觸發：對手物質化記憶費用 0 的牌，放置 1 個 buff 指示物（目前 ${cf.counters['buff']} 個）！`,
              oppId
            );
          }
        }
      }
    }

    const [matCard] = player.materialDeck.splice(matIdx, 1);
    if (isActivatingFromMat && /enters the field\s*\*?\*?ephemeral/i.test(matCard.effect ?? '')) {
      matCard.ephemeral = true;
    }
    player.materializeCountThisTurn += 1;
    if (hasTriggeredMat) {
      player.pendingMaterialize -= 1;
    } else if (!isActivatingFromMat) {
      player.materializedThisTurn = true;
    }
    if (isActivatingFromMat) {
      player.playedTypesThisTurn = Array.from(
        new Set([...(player.playedTypesThisTurn ?? []), ...matCard.types, ...matCard.subtypes])
      );
    }

    const stackItem: StackItem = {
      id: uuid(),
      sourceInstanceId: matCard.instanceId,
      slug: matCard.slug,
      name: matCard.name,
      nameZh: matCard.nameZh,
      controllerId: playerId,
      kind: 'MATERIALIZE',
      targetIds: [],
      description: `${player.name} materializes ${matCard.name}`,
      descriptionZh: `${player.name} 物質化 ${matCard.nameZh}`,
      cardSnapshot: matCard,
      payload: { card: matCard },
    };

    state.revealedCards = null;
    state.stack.push(stackItem);
    state.consecutivePasses = 0;
    this.addLog(state, stackItem.description, stackItem.descriptionZh, playerId);
    return { ok: true };
  }

  static checkPrideObeys(player: PlayerState, unit: CardInstance): { ok: boolean; error?: string } {
    const prideMatch = (unit.effect ?? '').match(/\bPride (\d+)\b/i);
    if (prideMatch && unit.types.includes('ALLY')) {
      const reqLv = parseInt(prideMatch[1], 10);
      const champ = player.field.find((c) => c.instanceId === player.championInstanceId);
      const byakkoRemoves =
        unit.subtypes.includes('BEAST') &&
        player.field.some((f) => f.slug === 'fabled-emerald-fatestone' || f.slug === 'byakko-white-tiger');
      if (!byakkoRemoves && (champ?.level ?? 0) < reqLv) {
        return {
          ok: false,
          error: `${unit.nameZh} 擁有「Pride ${reqLv}」，英雄需達到 Lv.${reqLv} 才會服從命令！`,
        };
      }
    }
    return { ok: true };
  }

  static declareAttack(
    state: GameState,
    playerId: string,
    attackerInstanceId: string,
    targetInstanceId: string,
    weaponInstanceId?: string,
    extraTargetIds: string[] = []
  ): { ok: boolean; error?: string } {
    if (state.winnerId) return { ok: false, error: 'Game is already finished.' };
    if (state.turnNumber === 1) {
      return { ok: false, error: '依官方規則，先攻玩家於第 1 回合不可宣告攻擊！' };
    }
    if (state.activePlayerId !== playerId || state.phase !== 'MAIN' || state.stack.length > 0) {
      return { ok: false, error: '只能在自己回合的 Main Phase 且堆疊為空時宣告攻擊。' };
    }

    const player = state.players[playerId];
    const attacker = player.field.find((c) => c.instanceId === attackerInstanceId);
    if (!attacker || attacker.rested) {
      return { ok: false, error: '攻擊者必須在場上且處於甦醒狀態。' };
    }
    // Validate optional wielded weapon (Champions only!)
    let weapon: CardInstance | undefined;
    if (weaponInstanceId) {
      if (!attacker.types.includes('CHAMPION')) {
        return { ok: false, error: '只有英雄（Champion）可以在攻擊時揮舞武器！' };
      }
      weapon = player.field.find(
        (c) => c.instanceId === weaponInstanceId && c.types.includes('WEAPON')
      );
      if (!weapon) {
        return { ok: false, error: '選擇的武器不在你的場上！' };
      }
      if (weapon.durability !== null && weapon.durability > 0 && (weapon.counters['durability'] ?? weapon.durability) <= 0) {
        return { ok: false, error: '此武器耐久度已歸零，無法使用！' };
      }
    }
    // Official Pride N ruling: Ally won't obey unless Champion level >= N (unless Beast + Byakko)
    const prideCheck = this.checkPrideObeys(player, attacker);
    if (!prideCheck.ok) return prideCheck;

    const opponentId = state.playerOrder.find((id) => id !== playerId);
    if (!opponentId) return { ok: false, error: 'No opponent.' };
    const opponent = state.players[opponentId];
    const target = opponent.field.find((c) => c.instanceId === targetInstanceId);
    if (!target) return { ok: false, error: 'Invalid attack target.' };

    // Official Omnishroud check: cannot be targeted by attacks
    if (hasEffectiveOmnishroud(target)) {
      return { ok: false, error: `${target.nameZh} 擁有「萬象護罩 (Omnishroud)」，無法成為攻擊目標！` };
    }

    // Official GA Rule: Only Champions, Allies, or Domains with life can be attacked (Weapons/Items/Regalia cannot be attacked!)
    const isAttackable =
      target.types.includes('CHAMPION') ||
      target.types.includes('ALLY') ||
      (target.types.includes('DOMAIN') && target.life !== null);
    if (!isAttackable) {
      return { ok: false, error: `${target.nameZh}（${target.types.join('/')}）不是可被攻擊的單位！` };
    }

    // Stealth check: cannot attack a unit with Stealth unless attacker (or wielded weapon) has True Sight
    const hasTS = hasKeyword(attacker, 'True Sight') || (weapon ? hasKeyword(weapon, 'True Sight') : false);
    if (hasEffectiveStealth(state, target) && !hasTS) {
      return { ok: false, error: `${target.nameZh} 擁有「潛行 (Stealth)」，沒有真視無法攻擊！` };
    }

    // Official Taunt ruling: Only AWAKE (!rested) units with Taunt (or grantedTauntUntilTurn) force priority targeting; Unblockable ignores Taunt
    const tauntUnits = opponent.field.filter(
      (c) =>
        (c.types.includes('CHAMPION') || c.types.includes('ALLY')) &&
        !c.rested &&
        (hasKeyword(c, 'Taunt') || (c.grantedTauntUntilTurn !== undefined && c.grantedTauntUntilTurn >= state.turnNumber))
    );
    if (
      tauntUnits.length > 0 &&
      !hasKeyword(attacker, 'Taunt') &&
      !hasTS &&
      !hasKeyword(attacker, 'Unblockable') &&
      !(weapon && hasKeyword(weapon, 'Unblockable'))
    ) {
      if (!tauntUnits.some((u) => u.instanceId === targetInstanceId)) {
        return { ok: false, error: '對手場上有清醒的「嘲諷 (Taunt)」單位，必須優先攻擊嘲諷單位！' };
      }
    }

    const isCleave = hasKeyword(attacker, 'Cleave') || (weapon ? hasKeyword(weapon, 'Cleave') : false);
    const multistrikeLimit = getMultistrikeCount(attacker, player) + (weapon ? getMultistrikeCount(weapon, player) : 0);
    const validExtraTargets =
      multistrikeLimit > 0
        ? extraTargetIds
            .filter((eid) => eid !== targetInstanceId)
            .filter((eid) => {
              const u = opponent.field.find((c) => c.instanceId === eid);
              return (
                u &&
                !hasEffectiveOmnishroud(u) &&
                (!hasEffectiveStealth(state, u) || hasTS) &&
                (u.types.includes('CHAMPION') || u.types.includes('ALLY') || (u.types.includes('DOMAIN') && u.life !== null))
              );
            })
            .slice(0, multistrikeLimit)
        : [];
    const critMatch = ((attacker.effect ?? '') + '\n' + (weapon?.effect ?? ''))
      .replace(/\*\*/g, '')
      .replace(/\([^)]*\)/g, ' ')
      .match(/\bCritical (\d+)\b/i);
    const criticalValue = critMatch ? parseInt(critMatch[1], 10) : 0;

    // Official GA Rule: Attacking rests the attacking unit (Champion or Ally)
    attacker.rested = true;
    state.phase = 'COMBAT_DEFEND';
    state.combat = {
      attackerInstanceId,
      targetInstanceId,
      weaponInstanceId: weapon?.instanceId,
      isCleave,
      extraDefenderIds: validExtraTargets.length > 0 ? validExtraTargets : undefined,
      criticalValue,
      resolved: false,
    };
    state.priorityPlayerId = opponentId;
    state.consecutivePasses = 0;

    this.addLog(
      state,
      `${attacker.name}${weapon ? ` wielding ${weapon.name}` : ''} attacks ${target.name}!`,
      `${attacker.nameZh}${weapon ? ` 揮舞「${weapon.nameZh}」` : ''} 向 ${target.nameZh} 發起攻擊！`,
      playerId
    );

    // Official ALL On Attack triggers (attacker + linked objects + wielded weapon, supporting Seiryuu's Command "trigger all of its on attack abilities twice"!)
    this.triggerAllOnAttackAbilities(state, attacker, weapon, playerId, targetInstanceId);
    return { ok: true };
  }

  static triggerAllOnAttackAbilities(
    state: GameState,
    attacker: CardInstance,
    weapon: CardInstance | undefined,
    playerId: string,
    attackTargetId?: string
  ): void {
    const player = state.players[playerId];
    if (!player) return;
    const champ = player.field.find((c) => c.instanceId === player.championInstanceId);
    const times =
      attacker.doubleOnAttackUntilTurn === state.turnNumber
        ? 1 + Math.max(1, attacker.onAttackExtraTriggers ?? 1)
        : 1;

    if (times > 1) {
      this.addLog(
        state,
        `Seiryuu's Command active: triggering all On Attack abilities of ${attacker.name} ${times} times!`,
        `Seiryuu's Command 生效中：「${attacker.nameZh}」的全部【攻擊時】異能將觸發 ${times} 次！`,
        playerId
      );
    }

    // 1. Collect ALL On Attack clauses from attacker itself (excluding Seiryuu's special choice handled below) + any linked objects granting "On Attack: ..."
    const onAttackClauses: Array<{ source: CardInstance; clause: string }> = [];
    if (attacker.slug !== 'seiryuu-azure-dragon') {
      const cleanAttackerEff = (attacker.effect ?? '').replace(/\*\*/g, '').replace(/\*(.*?)\*/g, '$1');
      for (const rawLine of cleanAttackerEff.split(/\n+/)) {
        const l = rawLine.trim();
        if (!/On Attack\s*:/i.test(l)) continue;
        const bonus = checkLineBonusConditions(player, attacker, l);
        if (!bonus.ok) continue;
        for (const m of bonus.strippedLine.matchAll(/On Attack\s*:\s*([^"\n]+)/gi)) {
          onAttackClauses.push({ source: attacker, clause: m[1].trim() });
        }
      }
    }
    for (const linked of player.field) {
      if (linked.linkedToInstanceId !== attacker.instanceId) continue;
      const cleanLinkEff = (linked.effect ?? '').replace(/\*\*/g, '').replace(/\*(.*?)\*/g, '$1');
      for (const m of cleanLinkEff.matchAll(/On Attack\s*:\s*([^"\n]+)/gi)) {
        onAttackClauses.push({ source: attacker, clause: m[1].trim() });
      }
    }

    const defaultTargetIds = attackTargetId ? [attackTargetId] : [];
    for (let t = 0; t < times; t++) {
      for (const entry of onAttackClauses) {
        // Kraal, Stonescale Tyrant: "Reveal the top two cards of your deck and put them into your material deck preserved."
        if (/reveal the top two cards of your deck and put them into your material deck preserved/i.test(entry.clause)) {
          const moved: CardInstance[] = [];
          for (let k = 0; k < 2 && player.mainDeck.length > 0; k++) {
            const top = player.mainDeck.shift()!;
            top.zone = 'materialDeck';
            top.preserved = true;
            player.materialDeck.push(top);
            moved.push(top);
          }
          if (moved.length > 0) {
            this.revealCardsToAll(
              state,
              playerId,
              `${attacker.nameZh}${times > 1 ? `（第 ${t + 1}/${times} 次）` : ''}`,
              moved,
              `展示牌庫頂 ${moved.length} 張牌並以保存（Preserved）狀態放入物質牌組！`
            );
          }
          continue;
        }
        this.resolveTriggerClause(
          state,
          entry.source,
          playerId,
          entry.clause,
          times > 1 ? `On Attack #${t + 1}/${times}` : 'On Attack',
          defaultTargetIds
        );
      }
    }

    // 2. Seiryuu, Azure Dragon [Guo Jia Bonus] On Attack (queues remainingTriggers so user picks BOTH times cleanly!)
    if (attacker.slug === 'seiryuu-azure-dragon' && champ && /Guo Jia/i.test(champ.name)) {
      this.openChoice(
        state,
        playerId,
        'seiryuu-azure-dragon-attack',
        times > 1 ? `Seiryuu, Azure Dragon（第 1 / ${times} 次觸發）` : 'Seiryuu, Azure Dragon',
        times > 1
          ? `【Seiryuu's Command 觸發兩次 · 第 1/${times} 次】【郭嘉加成】【攻擊時】請選擇一項效果：`
          : '【郭嘉加成】【攻擊時】請選擇一項效果：',
        [
          { id: 'arcane_blast', label: '生成一張 Arcane Blast 並放逐之（放逐區中可無視屬性需求使用）' },
          { id: 'empower', label: '獲得 Empower X+2（X 為放逐區 arcane 屬性牌數量）' },
        ],
        {
          remainingTriggers: times - 1,
          triggerIndex: 1,
          totalTriggers: times,
        }
      );
    }

    // 3. Wielded weapon On Attack triggers (all matching lines)
    if (weapon) {
      const cleanWepEff = (weapon.effect ?? '').replace(/\*\*/g, '').replace(/\*(.*?)\*/g, '$1');
      for (const m of cleanWepEff.matchAll(/On Attack\s*:\s*([^\n]+)/gi)) {
        this.resolveTriggerClause(state, weapon, playerId, m[1].trim(), 'On Attack', defaultTargetIds);
      }
    }
  }

  static activateAbility(
    state: GameState,
    playerId: string,
    cardInstanceId: string,
    targetIds: string[] = [],
    handCostIds: string[] = [],
    reservableIds: string[] = [],
    abilityIndex = 0,
    lineageCardInstanceId?: string
  ): { ok: boolean; error?: string } {
    if (state.winnerId) return { ok: false, error: 'Game is already finished.' };
    if (state.priorityPlayerId !== playerId) {
      return { ok: false, error: '目前不是你的響應時機 (Opportunity)。' };
    }
    state.revealedCards = null;
    // Cancel opposing player's auto-pass when an ability is activated so they get full Opportunity (e.g. for Lineage Release!)
    if (state.autoPassPlayerId && state.autoPassPlayerId !== playerId) {
      state.autoPassPlayerId = null;
    }
    const topStack = state.stack[state.stack.length - 1];
    if (topStack?.cardSnapshot && hasKeyword(topStack.cardSnapshot, 'Interdiction')) {
      return { ok: false, error: '堆疊頂端卡牌具有「Interdiction」，所有玩家無法回應！請讓過結算。' };
    }
    const player = state.players[playerId];
    const idx = player.field.findIndex((c) => c.instanceId === cardInstanceId);
    if (idx < 0) return { ok: false, error: 'Card not on your field.' };

    const card = player.field[idx];
    const prideCheck = this.checkPrideObeys(player, card);
    if (!prideCheck.ok) return prideCheck;
    const allAbilities = getActivatedAbilities(card, player, state);
    const ability = lineageCardInstanceId
      ? allAbilities.find(
          (a) => a.costType === 'LINEAGE_RELEASE' && a.lineageReleaseCard?.instanceId === lineageCardInstanceId
        ) ?? null
      : getActivatedAbility(card, player, state, abilityIndex);
    if (!ability) {
      return {
        ok: false,
        error: lineageCardInstanceId
          ? '此內層血脈卡目前無法發動血脈解放（例如需堆疊上有符合條件的目標，或未達條件）。'
          : '此卡沒有可自動發動的主動能力。',
      };
    }
    if (ability.slowOnly && (state.activePlayerId !== playerId || state.phase !== 'MAIN' || state.stack.length > 0)) {
      return { ok: false, error: '此異能只能在自己回合的 Main Phase 且堆疊為空時以慢速啟動！' };
    }

    const isAsSpell = /\bAs a Spell\b/i.test(ability.effectClause);
    for (const tid of targetIds) {
      const tf = this.findCardAnywhere(state, tid);
      if (tf) {
        if (hasEffectiveOmnishroud(tf.card)) {
          return { ok: false, error: `${tf.card.nameZh} 擁有「萬象護罩 (Omnishroud)」，無法成為任何效果的目標！` };
        }
        if (isAsSpell && hasEffectiveSpellshroud(state, tf.player, tf.card)) {
          return { ok: false, error: `${tf.card.nameZh} 擁有「法術護罩 (Spellshroud)」，無法成為視為法術（As a Spell）之異能的目標！` };
        }
      }
    }

    // Handle Lineage Release (e.g. Guo Jia, Blessed Scion inside Lv.3 Guo Jia, Heaven's Favored inner lineage)
    if (ability.costType === 'LINEAGE_RELEASE' && ability.lineageReleaseCard) {
      const innerCard = ability.lineageReleaseCard;
      const lrIdx = (card.lineageCards ?? []).findIndex(
        (lc) => lc.instanceId === innerCard.instanceId
      );
      if (lrIdx < 0 || lrIdx >= (card.lineageCards?.length ?? 1) - 1) {
        return { ok: false, error: '該卡目前不在英雄的內層血脈（Inner Lineage）中，無法使用血脈解放！' };
      }
      const [banishedInner] = card.lineageCards!.splice(lrIdx, 1);
      const nameIdx = card.lineage.indexOf(banishedInner.name);
      if (nameIdx >= 0) card.lineage.splice(nameIdx, 1);
      banishedInner.zone = 'banishment';
      player.banishment.push(banishedInner);

      const stackItem: StackItem = {
        id: uuid(),
        sourceInstanceId: banishedInner.instanceId,
        slug: banishedInner.slug,
        name: `${banishedInner.name} (Lineage Release)`,
        nameZh: `${banishedInner.nameZh}（血脈解放）`,
        controllerId: playerId,
        kind: 'ABILITY',
        targetIds,
        description: `${player.name} activates Lineage Release (banished ${banishedInner.name} from inner lineage)`,
        descriptionZh: `${player.name} 發動「血脈解放 (Lineage Release)」，從內層血脈放逐 ${banishedInner.nameZh}！`,
        cardSnapshot: banishedInner,
        payload: { effectClause: ability.effectClause },
      };
      state.stack.push(stackItem);
      state.consecutivePasses = 0;
      this.addLog(state, stackItem.description, stackItem.descriptionZh, playerId);
      return { ok: true };
    }

    if (ability.effectClause === 'DIAO_CHAN_MEMORY_SPELL') {
      if (state.activePlayerId === playerId) {
        return { ok: false, error: 'Diao Chan 的異能只能在「對手回合」啟動！' };
      }
      if (card.rested) {
        return { ok: false, error: '此卡已經處於橫置狀態，無法橫置發動。' };
      }
      const glimmerHave = card.counters['glimmer'] ?? 0;
      const reactionSpells = player.memory.filter(
        (c) =>
          (c.speed || c.subtypes.includes('REACTION')) &&
          c.subtypes.includes('SPELL') &&
          calculateEffectiveCost(player, c, 'PLAY_CARD', state) <= glimmerHave
      );
      if (reactionSpells.length === 0) {
        return {
          ok: false,
          error: `記憶區沒有可施放的 Reaction 法術（目前 glimmer 指示物：${glimmerHave} 個）！`,
        };
      }
      card.rested = true;
      card.abilityActivationCount = (card.abilityActivationCount ?? 0) + 1;
      this.openCardSelect(
        state,
        playerId,
        'diao-chan-memory-spell',
        'Diao Chan, Enchantress',
        reactionSpells,
        0,
        1
      );
      return { ok: true };
    }

    const abTargetReq = getTargetRequirement(ability.effectClause, 'ACTIVATE_ABILITY');
    if (abTargetReq.needsTarget) {
      const allFieldUnits = state.playerOrder.flatMap((pid) =>
        state.players[pid].field.map((u) => ({ u, pid }))
      );
      const isValidAbTarget = (u: CardInstance, pid: string) => {
        if (hasEffectiveOmnishroud(u)) return false;
        if (isAsSpell && hasEffectiveSpellshroud(state, state.players[pid], u)) return false;
        if (/another target/i.test(ability.effectClause) && u.instanceId === card.instanceId) return false;
        if (abTargetReq.allowedTypes && !abTargetReq.allowedTypes.some((t) => u.types.includes(t))) return false;
        if (abTargetReq.maxMemoryCost !== undefined || abTargetReq.maxReserveCost !== undefined) {
          const okMem = abTargetReq.maxMemoryCost !== undefined && u.costMemory !== null && u.costMemory <= abTargetReq.maxMemoryCost;
          const okRes = abTargetReq.maxReserveCost !== undefined && u.costReserve !== null && u.costReserve <= abTargetReq.maxReserveCost;
          if (!okMem && !okRes) return false;
        }
        if (abTargetReq.allyOnly && !u.types.includes('ALLY')) return false;
        if (abTargetReq.championOnly && !u.types.includes('CHAMPION')) return false;
        if (abTargetReq.nonChampionOnly && u.types.includes('CHAMPION')) return false;
        if (abTargetReq.requiredSubtype && !u.subtypes.includes(abTargetReq.requiredSubtype)) return false;
        if (abTargetReq.controllerFilter === 'SELF' && pid !== playerId) return false;
        if (abTargetReq.controllerFilter === 'OPPONENT' && pid === playerId) return false;
        return true;
      };
      if (targetIds.length > 0) {
        const tf = this.findCardAnywhere(state, targetIds[0]);
        if (!tf || tf.zone !== 'field' || !isValidAbTarget(tf.card, tf.player.id)) {
          return { ok: false, error: `選擇的目標不符合條件（需要：${abTargetReq.labelZh}）！` };
        }
      } else if (abTargetReq.required && allFieldUnits.some(({ u, pid }) => isValidAbTarget(u, pid))) {
        return { ok: false, error: `此異能必須指定一個目標（${abTargetReq.labelZh}）！` };
      }
    }

    if (ability.requiredCounter) {
      const champ = player.field.find((c) => c.instanceId === player.championInstanceId);
      const have = champ?.counters[ability.requiredCounter.type] ?? 0;
      if (!champ || have < ability.requiredCounter.count) {
        return {
          ok: false,
          error: `指示物不足！需要移除 ${ability.requiredCounter.count} 個 ${ability.requiredCounter.type} 指示物（目前僅有 ${have} 個）。`,
        };
      }
      // Only deduct upfront if counter removal is a direct activation cost; if "You may remove ..." is in effectClause, deduct cleanly during resolution!
      if (!ability.deductCounterOnResolution) {
        champ.counters[ability.requiredCounter.type] = have - ability.requiredCounter.count;
      }
    }

    if (ability.banishGraveyardFire && ability.banishGraveyardFire > 0) {
      const fireGy = player.graveyard.filter((g) => g.elements.some((e) => e.toUpperCase() === 'FIRE'));
      if (fireGy.length < ability.banishGraveyardFire) {
        return {
          ok: false,
          error: `墓地火屬性牌不足！需要放逐 ${ability.banishGraveyardFire} 張火屬性牌（目前僅有 ${fireGy.length} 張）。`,
        };
      }
      for (let i = 0; i < ability.banishGraveyardFire; i++) {
        const targetFire = fireGy[i];
        const gIdx = player.graveyard.indexOf(targetFire);
        if (gIdx >= 0) {
          player.graveyard.splice(gIdx, 1);
          targetFire.zone = 'banishment';
          player.banishment.push(targetFire);
        }
      }
    }

    if (ability.reserveCost > 0) {
      const payRes = this.payCosts(state, playerId, handCostIds, [], ability.reserveCost, reservableIds);
      if (!payRes.ok) return payRes;
    }

    if (ability.requiresRest) {
      if (card.rested) return { ok: false, error: '此卡已經處於橫置狀態，無法橫置發動。' };
      card.rested = true;
    }
    if (ability.requiresBanish) {
      const curIdx = player.field.findIndex((c) => c.instanceId === cardInstanceId);
      if (curIdx >= 0) {
        player.field.splice(curIdx, 1);
        card.zone = 'banishment';
        player.banishment.push(card);
      }
    }
    if (ability.requiresSacrifice) {
      this.moveUnitToZone(state, cardInstanceId, 'graveyard');
    }
    card.abilityActivationCount = (card.abilityActivationCount ?? 0) + 1;

    const stackItem: StackItem = {
      id: uuid(),
      sourceInstanceId: card.instanceId,
      slug: card.slug,
      name: card.name,
      nameZh: card.nameZh,
      controllerId: playerId,
      kind: 'ABILITY',
      targetIds,
      description: `${player.name} activates ${card.name}: ${ability.label}`,
      descriptionZh: `${player.name} 發動 ${card.nameZh} 的效果`,
      cardSnapshot: card,
      payload: { effectClause: ability.effectClause },
    };

    state.revealedCards = null;
    state.stack.push(stackItem);
    state.consecutivePasses = 0;
    this.addLog(state, stackItem.description, stackItem.descriptionZh, playerId);
    return { ok: true };
  }

  static declareIntercept(
    state: GameState,
    playerId: string,
    interceptorInstanceId: string
  ): { ok: boolean; error?: string } {
    if (state.phase !== 'COMBAT_DEFEND' || !state.combat) {
      return { ok: false, error: '目前不在防禦宣告階段。' };
    }
    const attacker = this.findCardAnywhere(state, state.combat.attackerInstanceId)?.card;
    if (attacker && (hasKeyword(attacker, 'Unblockable') || hasKeyword(attacker, 'Cleave'))) {
      return { ok: false, error: '此攻擊具有「Unblockable / Cleave」，無法被攔截！' };
    }
    const player = state.players[playerId];
    const interceptor = player.field.find((c) => c.instanceId === interceptorInstanceId);
    if (!interceptor || interceptor.rested || !hasKeyword(interceptor, 'Intercept')) {
      return { ok: false, error: '只能使用處於甦醒狀態且擁有「攔截 (Intercept)」的單位進行攔截。' };
    }
    const prideCheck = this.checkPrideObeys(player, interceptor);
    if (!prideCheck.ok) return prideCheck;

    interceptor.rested = true;
    state.combat.interceptorInstanceId = interceptorInstanceId;
    this.addLog(
      state,
      `${interceptor.name} intercepts the attack!`,
      `${interceptor.nameZh} 進行了攔截！`,
      playerId
    );
    return { ok: true };
  }

  static passPriority(state: GameState, playerId: string): { ok: boolean; error?: string } {
    if (state.winnerId) return { ok: false, error: 'Game is already finished.' };
    if (state.priorityPlayerId !== playerId) {
      return { ok: false, error: 'Not your priority.' };
    }
    // Official CR: Neither player can pass priority while ANY pending trigger choice / deck view / name-card modal is unresolved!
    const blockingPlayer = state.playerOrder
      .map((pid) => state.players[pid])
      .find((p) => p && (p.pendingChoice || p.pendingDeckView || p.pendingNameCard));
    if (blockingPlayer) {
      return {
        ok: false,
        error:
          blockingPlayer.id === playerId
            ? '請先完成目前的選擇視窗，再繼續讓過！'
            : `等待 ${blockingPlayer.name} 完成觸發效果選擇...`,
      };
    }

    state.consecutivePasses += 1;
    const otherPlayerId = state.playerOrder.find((id) => id !== playerId) ?? playerId;

    if (state.consecutivePasses < 2) {
      state.priorityPlayerId = otherPlayerId;
      return { ok: true };
    }

    // Both players passed consecutively
    state.consecutivePasses = 0;

    if (state.stack.length > 0) {
      this.resolveTopOfStack(state);
      // Preserve defending player's priority if an ATTACK card just resolved into COMBAT_DEFEND!
      if (state.phase !== 'COMBAT_DEFEND') {
        state.priorityPlayerId = state.activePlayerId;
      }
      return { ok: true };
    }

    // Stack is empty: advance phase
    this.advancePhase(state);
    return { ok: true };
  }

  static resolveTopOfStack(state: GameState): void {
    const item = state.stack.pop();
    if (!item) return;

    const controller = state.players[item.controllerId];
    const card = item.payload?.card as CardInstance | undefined;

    if (item.kind === 'MATERIALIZE' && card) {
      if (hasKeyword(card, 'Hindered')) {
        card.rested = true;
      }
      if (hasKeyword(card, 'Bulwark')) {
        card.counters['bulwark'] = (card.counters['bulwark'] ?? 0) + 1;
      }
      if (card.types.includes('WEAPON') && card.durability !== null && card.durability > 0) {
        card.counters['durability'] = card.durability;
      }
      if (card.types.includes('CHAMPION')) {
        const oldChampIdx = controller.field.findIndex(
          (c) => c.instanceId === controller.championInstanceId
        );
        if (oldChampIdx >= 0) {
          const oldChamp = controller.field[oldChampIdx];
          // Inherit damage, counters, lineage, lineageCards & lineageElements onto new Champion level
          card.damage = oldChamp.damage;
          card.counters = { ...oldChamp.counters };
          card.lineage = [...oldChamp.lineage, card.name];
          card.lineageCards = [
            ...(oldChamp.lineageCards ?? [{ ...oldChamp, lineageCards: undefined }]),
            { ...card, lineageCards: undefined },
          ];
          card.lineageElements = Array.from(
            new Set([...(oldChamp.lineageElements ?? oldChamp.elements), ...card.elements])
          );
          controller.field.splice(oldChampIdx, 1, card);
        } else {
          card.lineage = [card.name];
          card.lineageCards = [{ ...card, lineageCards: undefined }];
          card.lineageElements = [...card.elements];
          controller.field.push(card);
        }
        card.zone = 'field';
        controller.championInstanceId = card.instanceId;
      } else {
        const linkReq = getLinkRequirement(card.effect);
        if (linkReq) {
          const explicit = item.targetIds[0] ? this.findCardAnywhere(state, item.targetIds[0]) : null;
          const autoTarget =
            explicit && explicit.zone === 'field'
              ? explicit.card
              : controller.field.find(
                  (u) =>
                    (!linkReq.allowedTypes || linkReq.allowedTypes.some((t) => u.types.includes(t))) &&
                    (!linkReq.requiredSubtype || u.subtypes.includes(linkReq.requiredSubtype))
                );
          if (autoTarget) {
            card.linkedToInstanceId = autoTarget.instanceId;
            this.addLog(
              state,
              `${card.name} materialized linked to ${autoTarget.name}.`,
              `${card.nameZh} 物質化並連結至「${autoTarget.nameZh}」！`,
              item.controllerId
            );
          }
        }
        card.zone = 'field';
        controller.field.push(card);
      }

      resolveAutomaticEffect(this.makeEffectContext(state, card, item, item.controllerId));
      this.triggerOnObjectEntered(state, item.controllerId, card);
      if (card.types.includes('CHAMPION')) {
        this.triggerOnChampionLevelUp(state, item.controllerId, card);
      }
      this.checkStateBasedActions(state);
      return;
    }

    if (item.kind === 'ABILITY' || item.kind === 'TRIGGER') {
      const sourceCard = item.sourceInstanceId
        ? this.findCardAnywhere(state, item.sourceInstanceId)?.card
        : undefined;
      resolveAutomaticEffect(this.makeEffectContext(state, sourceCard, item, item.controllerId));
      this.checkStateBasedActions(state);
      return;
    }

    if (item.kind === 'CARD' && card) {
      // Official Keyword #28: Track resolved Aenean Progression cards
      if (hasKeyword(card, 'Aenean Progression')) {
        controller.aeneanProgressionCount = (controller.aeneanProgressionCount ?? 0) + 1;
      }

      // Official ATTACK card resolution -> enters Intent & initiates Combat!
      if (card.types.includes('ATTACK')) {
        const oppId = state.playerOrder.find((id) => id !== item.controllerId);
        const opp = oppId ? state.players[oppId] : undefined;
        const attackerId =
          (typeof item.payload?.attackerInstanceId === 'string' ? item.payload.attackerInstanceId : null) ??
          controller.championInstanceId;
        const attacker = attackerId ? controller.field.find((c) => c.instanceId === attackerId) : undefined;
        // Pick legal target (explicit targetId, else awake Taunt, else opponent Champion)
        const tauntTarget = opp?.field.find(
          (u) => (u.types.includes('CHAMPION') || u.types.includes('ALLY')) && !u.rested && hasKeyword(u, 'Taunt')
        );
        const chosenTarget =
          (item.targetIds[0] ? opp?.field.find((u) => u.instanceId === item.targetIds[0]) : undefined) ??
          (!hasKeyword(card, 'Unblockable') ? tauntTarget : undefined) ??
          (opp?.championInstanceId ? opp.field.find((u) => u.instanceId === opp.championInstanceId) : undefined);

        if (attacker && chosenTarget && oppId) {
          const isCleave = hasKeyword(card, 'Cleave') || hasKeyword(attacker, 'Cleave');
          const msLimit = Math.max(getMultistrikeCount(card, controller), getMultistrikeCount(attacker, controller));
          const extraDefenderIds =
            msLimit > 0
              ? item.targetIds
                  .slice(1)
                  .filter((id) => id !== chosenTarget.instanceId && opp?.field.some((u) => u.instanceId === id))
                  .slice(0, msLimit)
              : [];
          const critMatch = (card.effect ?? '').replace(/\*\*/g, '').replace(/\([^)]*\)/g, ' ').match(/\bCritical (\d+)\b/i);
          state.phase = 'COMBAT_DEFEND';
          state.combat = {
            attackerInstanceId: attacker.instanceId,
            targetInstanceId: chosenTarget.instanceId,
            attackCardInstanceId: card.instanceId,
            attackCard: card,
            isCleave,
            extraDefenderIds: extraDefenderIds.length > 0 ? extraDefenderIds : undefined,
            criticalValue: critMatch ? parseInt(critMatch[1], 10) : 0,
            resolved: false,
          };
          state.priorityPlayerId = oppId;
          state.consecutivePasses = 0;
          this.addLog(
            state,
            `${attacker.name} attacks ${chosenTarget.name} using Attack card ${card.name} (Power ${card.power ?? 0})!`,
            `${attacker.nameZh} 使用攻擊牌「${card.nameZh}」（力量 ${card.power ?? 0}）向 ${chosenTarget.nameZh} 發起攻擊！`,
            item.controllerId
          );
          // Trigger ALL On Attack abilities on the attacking unit (incl. Seiryuu's Command double triggers!) AND on the Attack card itself!
          this.triggerAllOnAttackAbilities(state, attacker, undefined, item.controllerId, chosenTarget.instanceId);
          const cleanAcEff = (card.effect ?? '').replace(/\*\*/g, '').replace(/\*(.*?)\*/g, '$1');
          for (const atkM of cleanAcEff.matchAll(/On Attack\s*:\s*([^\n]+)/gi)) {
            this.resolveTriggerClause(state, card, item.controllerId, atkM[1].trim(), 'On Attack');
          }
          resolveAutomaticEffect(this.makeEffectContext(state, card, item, item.controllerId));
          this.checkStateBasedActions(state);
          return;
        }
      }

      const staysOnField =
        card.types.includes('ALLY') ||
        card.types.includes('REGALIA') ||
        card.types.includes('WEAPON') ||
        card.types.includes('ITEM') ||
        card.types.includes('DOMAIN') ||
        card.types.includes('PHANTASIA');

      if (staysOnField) {
        if (hasKeyword(card, 'Hindered')) card.rested = true;
        if (hasKeyword(card, 'Bulwark')) card.counters['bulwark'] = (card.counters['bulwark'] ?? 0) + 1;
        if (card.types.includes('WEAPON') && card.durability !== null && card.durability > 0) {
          card.counters['durability'] = card.durability;
        }
        // Official Keyword #61 & #62: Attach Link object to target on enter!
        if (getLinkRequirement(card.effect) && item.targetIds[0]) {
          const linkTarget = this.findCardAnywhere(state, item.targetIds[0]);
          if (linkTarget && linkTarget.zone === 'field') {
            card.linkedToInstanceId = linkTarget.card.instanceId;
            this.addLog(
              state,
              `${card.name} entered linked to ${linkTarget.card.name}.`,
              `${card.nameZh} 進場並連結至「${linkTarget.card.nameZh}」！`,
              item.controllerId
            );
          }
        }
        card.zone = 'field';
        controller.field.push(card);
      } else {
        card.zone = 'graveyard';
        controller.graveyard.push(card);
      }

      // Check Stifling Gyre: if an ally with chosenCardName enters and has On Enter, prompt controller to pay (4) or negate On Enter!
      const gyreBlocking =
        staysOnField &&
        card.types.includes('ALLY') &&
        /\bOn Enter\b/i.test(card.effect ?? '') &&
        state.playerOrder.some((pid) =>
          state.players[pid].field.some(
            (f) =>
              f.slug === 'stifling-gyre' &&
              f.chosenCardName &&
              f.chosenCardName.toLowerCase() === card.name.toLowerCase()
          )
        );
      if (gyreBlocking) {
        const canPay = controller.hand.length >= 4;
        this.openChoice(
          state,
          item.controllerId,
          'stifling-gyre-trigger',
          'Stifling Gyre（反擊進場觸發）',
          `場上的 Stifling Gyre 宣告了「${card.name}」！\n除非你支付 (4)，否則 ${card.nameZh} 的進場效果將被反擊！`,
          [
            ...(canPay ? [{ id: 'pay', label: '支付 (4)（保留進場效果）' }] : []),
            { id: 'negate', label: '不支付 (4)（進場效果無效）' },
          ],
          { allyInstanceId: card.instanceId, targetIds: item.targetIds }
        );
      } else {
        resolveAutomaticEffect(this.makeEffectContext(state, card, item, item.controllerId));
      }

      if (staysOnField) {
        this.triggerOnObjectEntered(state, item.controllerId, card);
      }
      // Official Empower ruling: consumed after the next Spell card resolves
      if (card.subtypes.includes('SPELL')) {
        const champ = controller.field.find((c) => c.instanceId === controller.championInstanceId);
        if (champ && (champ.counters['empower'] ?? 0) > 0) {
          champ.counters['empower'] = 0;
        }
      }
      this.checkStateBasedActions(state);
    }
  }

  static advancePhase(state: GameState): void {
    const active = state.players[state.activePlayerId];
    const nextPlayerId = state.playerOrder.find((id) => id !== state.activePlayerId) ?? state.activePlayerId;

    switch (state.phase) {
      case 'WAKE_UP': {
        for (const c of active.field) {
          c.rested = false;
        }
        this.addLog(state, `${active.name}: Wake Up Phase.`, `${active.name}：甦醒階段（所有單位甦醒）。`, active.id);
        state.phase = 'MATERIALIZE';
        state.priorityPlayerId = active.id;
        break;
      }
      case 'MATERIALIZE': {
        state.phase = 'RECOLLECTION';
        this.addLog(
          state,
          `${active.name}: Recollection Phase begins (Opportunity to respond before returning Memory to Hand).`,
          `${active.name}：回憶階段開始（雙方可先回應，雙方讓過結束回憶階段時才將記憶區移回手牌）。`,
          active.id
        );
        // Check beginning of recollection phase triggers (e.g. Optical Control, Incandescent Reliquary, Fractal of Rain)
        const optIdx = active.field.findIndex((c) => c.slug === 'optical-control');
        if (optIdx >= 0) {
          const [opt] = active.field.splice(optIdx, 1);
          opt.zone = 'graveyard';
          active.graveyard.push(opt);
          this.drawCards(state, active.id, 1);
          this.addLog(
            state,
            `Optical Control sacrificed at Recollection Phase and drew 1 card.`,
            `Optical Control 於回憶階段自我犧牲並抽了 1 張牌。`,
            active.id
          );
        }
        if (active.field.some((c) => c.slug === 'incandescent-reliquary')) {
          const myInf = active.hand.length + active.memory.length;
          const oppId = state.playerOrder.find((id) => id !== active.id);
          const oppInf = oppId ? state.players[oppId].hand.length + state.players[oppId].memory.length : Infinity;
          if (myInf <= oppInf) {
            this.drawCards(state, active.id, 1);
            this.addLog(
              state,
              `Incandescent Reliquary: least influence -> drew 1 card.`,
              `Incandescent Reliquary 於回憶階段觸發（影響力最少）：抽 1 張牌。`,
              active.id
            );
          }
        }
        if (active.field.some((c) => c.slug === 'fractal-of-rain' && c.imbued)) {
          this.openChoice(
            state,
            active.id,
            'fractal-of-rain-recollection',
            'Fractal of Rain（Imbued）',
            '【回憶階段開始】Fractal of Rain 已灌注！請選擇要磨 1 張牌的玩家：',
            [
              { id: 'opp', label: '對手（牌庫頂 1 張送入墓地）' },
              { id: 'self', label: '自己（牌庫頂 1 張送入墓地）' },
            ]
          );
        }
        const activeChampRec = active.field.find((c) => c.instanceId === active.championInstanceId);
        // Official Inherited Effect Recollection Damage (e.g. Blight's Ring, Haunting Demise in Champion's lineage)
        if (activeChampRec && activeChampRec.lineageCards?.length) {
          for (const lc of activeChampRec.lineageCards) {
            const inhRecDmg = (lc.effect ?? '').replace(/\*\*/g, '').match(/Inherited Effect[\s\S]{0,40}beginning of your recollection phase,\s*deal (\d+) unpreventable damage/i);
            if (inhRecDmg) {
              const dmg = parseInt(inhRecDmg[1], 10);
              activeChampRec.damage += dmg;
              this.addLog(
                state,
                `${lc.name} (Inherited Effect): dealt ${dmg} unpreventable damage to ${activeChampRec.name} at Recollection.`,
                `${lc.nameZh}【繼承效果】：回憶階段對 ${activeChampRec.nameZh} 造成 ${dmg} 點無法防止的傷害！`,
                active.id
              );
              this.checkStateBasedActions(state);
            }
          }
        }
        // Fabled Ruby Fatestone: "[Guo Jia Bonus] At the beginning of your recollection phase, deal 1 damage to each champion."
        if (activeChampRec && /Guo Jia/i.test(activeChampRec.name)) {
          if (active.field.some((c) => c.slug === 'fabled-ruby-fatestone')) {
            for (const pid of state.playerOrder) {
              const cid = state.players[pid]?.championInstanceId;
              if (cid) this.dealDamage(state, cid, 1, 'Fabled Ruby Fatestone', false);
            }
          }
          // Fabled Sapphire Fatestone: "[Guo Jia Bonus] At the beginning of your recollection phase, each player puts the top card of their deck into their graveyard."
          if (active.field.some((c) => c.slug === 'fabled-sapphire-fatestone')) {
            for (const pid of state.playerOrder) {
              const pl = state.players[pid];
              if (pl && pl.mainDeck.length > 0) {
                const top = pl.mainDeck.shift()!;
                top.zone = 'graveyard';
                pl.graveyard.push(top);
                if (pid === active.id) {
                  activeChampRec.counters['quest'] = (activeChampRec.counters['quest'] ?? 0) + 1;
                }
                this.addLog(
                  state,
                  `Fabled Sapphire Fatestone: ${pl.name} milled ${top.name}.`,
                  `Fabled Sapphire Fatestone【回憶階段】：${pl.name} 將牌庫頂 ${top.nameZh} 送入墓地！`,
                  pid
                );
              }
            }
          }
          // Submerged Fatestone: "[Guo Jia Bonus] At the beginning of your recollection phase, you may banish a card with floating memory from your graveyard. If you do, transform Submerged Fatestone."
          const subFs = active.field.find((c) => c.slug === 'submerged-fatestone');
          if (subFs && active.graveyard.some((g) => hasKeyword(g, 'Floating Memory'))) {
            this.openChoice(
              state,
              active.id,
              'you-may-transform',
              'Submerged Fatestone',
              '【回憶階段】是否從墓地放逐 1 張具有 Floating Memory 的牌，將 Submerged Fatestone 轉化翻面為 Commanding Sea Titan？',
              [
                { id: 'yes', label: '是，放逐墓地 Floating Memory 並轉化翻面' },
                { id: 'no', label: '否，保持現狀' },
              ],
              { sourceInstanceId: subFs.instanceId, costType: 'banish_fm_gy' }
            );
          }
        }
        // Official Keyword #59 & #9: Foster & On Foster at beginning of Recollection Phase
        for (const c of [...active.field]) {
          if (c.types.includes('ALLY') && hasKeyword(c, 'Foster') && !c.damagedSinceLastTurn && !c.fostered) {
            c.fostered = true;
            this.addLog(
              state,
              `${c.name} became Fostered at Recollection Phase!`,
              `${c.nameZh} 於回憶階段未曾受傷，成為「培育 (Fostered)」狀態！`,
              active.id
            );
            const fosterMatch = (c.effect ?? '').replace(/\*\*/g, '').match(/On Foster\s*:\s*([^\n]+)/i);
            if (fosterMatch) {
              this.resolveTriggerClause(state, c, active.id, fosterMatch[1], 'On Foster');
            }
          }
          // Official Keyword #8: On Charge N (add 1 charge counter at beginning of recollection phase; trigger first time charge >= N!)
          if (!c.onChargeTriggered) {
            const chargeSpec = getOnChargeSpec(c, active);
            if (chargeSpec) {
              c.counters['charge'] = (c.counters['charge'] ?? 0) + 1;
              this.addLog(
                state,
                `${c.name}: gained 1 charge counter (${c.counters['charge']}/${chargeSpec.threshold}).`,
                `${c.nameZh} 於回憶階段獲得 1 個充能（charge）指示物（${c.counters['charge']}/${chargeSpec.threshold}）！`,
                active.id
              );
              if (c.counters['charge'] >= chargeSpec.threshold) {
                c.onChargeTriggered = true;
                this.resolveTriggerClause(state, c, active.id, chargeSpec.clause, `On Charge ${chargeSpec.threshold}`);
              }
            }
          }
          // Official Keyword #37: Recollection-phase Cascade triggers (e.g. Bygone Days)
          if (/At the beginning of your recollection phase,\s*\*?\*?cascade\*?\*?\s*[—:-]/i.test(c.effect ?? '')) {
            const dummyItem: StackItem = {
              id: uuid(),
              sourceInstanceId: c.instanceId,
              slug: c.slug,
              name: `${c.name} (Cascade)`,
              nameZh: `${c.nameZh}（Cascade）`,
              controllerId: active.id,
              kind: 'TRIGGER',
              targetIds: [],
              description: `${c.name} triggers Cascade`,
              descriptionZh: `${c.nameZh} 觸發 Cascade`,
            };
            resolveCascadeBlock(
              (c.effect ?? '').replace(/\*\*/g, ''),
              this.makeEffectContext(state, c, dummyItem, active.id)
            );
          }
        }
        state.priorityPlayerId = active.id;
        break;
      }
      case 'RECOLLECTION': {
        // Official Recollection Rule: Memory cards return to Hand at the END of Recollection Phase after both players pass
        const memCount = active.memory.length;
        while (active.memory.length > 0) {
          const c = active.memory.shift()!;
          c.zone = 'hand';
          active.hand.push(c);
        }
        if (memCount > 0) {
          this.addLog(
            state,
            `${active.name}: Recollection Phase ended — returned ${memCount} card(s) from Memory to Hand.`,
            `${active.name}：回憶階段結束，將 ${memCount} 張記憶區卡牌收回手牌。`,
            active.id
          );
        }
        state.phase = 'DRAW';
        this.drawCards(state, active.id, 1);
        this.addLog(state, `${active.name}: Draw Phase (drew 1 card).`, `${active.name}：抽牌階段（抽 1 張牌）。`, active.id);
        state.priorityPlayerId = active.id;
        break;
      }
      case 'DRAW': {
        state.phase = 'MAIN';
        state.priorityPlayerId = active.id;
        break;
      }
      case 'COMBAT_DEFEND': {
        // Resolve Combat Damage (Weapon power & durability, Attack card power, Ranged N, Commanded Will N, Cleave, Critical N, Retaliation Rest / Steadfast / Ambush!)
        if (state.combat) {
          const attacker = this.findCardAnywhere(state, state.combat.attackerInstanceId)?.card;
          const weapon = state.combat.weaponInstanceId
            ? this.findCardAnywhere(state, state.combat.weaponInstanceId)?.card
            : undefined;
          const attackCard = state.combat.attackCard;
          const defenderId = state.combat.interceptorInstanceId ?? state.combat.targetInstanceId;
          const defenderFound = this.findCardAnywhere(state, defenderId);
          const defender = defenderFound?.card;
          if (attacker && defender && defenderFound) {
            const attackerOwner = state.players[attacker.controllerId];
            // Passive auras: Adept Swordmaster ("Weapons you control get +1 power"), Avatar of Byakko (base power = highest Beast ally power)
            const weaponAuraBonus =
              weapon &&
              attackerOwner?.field.some((f) => f.slug === 'adept-swordmaster' && matchesClassBonus(attackerOwner, f))
                ? 1
                : 0;
            const weaponPower =
              weapon && weapon.zone === 'field'
                ? Math.max(0, (weapon.power ?? 0) + weapon.powerMod + (weapon.counters['buff'] ?? 0) + weaponAuraBonus)
                : 0;
            const attackCardPower = attackCard ? Math.max(0, (attackCard.power ?? 0) + attackCard.powerMod) : 0;
            let baseAttackerPower = attacker.power ?? 0;
            if (attacker.slug === 'avatar-of-byakko' && attackerOwner) {
              const ch = attackerOwner.field.find((c) => c.instanceId === attackerOwner.championInstanceId);
              if (ch && /Guo Jia/i.test(ch.name)) {
                const maxBeastPwr = attackerOwner.field
                  .filter((u) => u.types.includes('ALLY') && u.subtypes.includes('BEAST'))
                  .reduce((m, u) => Math.max(m, u.power ?? 0), baseAttackerPower);
                baseAttackerPower = maxBeastPwr;
              }
            }
            // Official Keyword #41: Ranged N (+N power while Distant, INCLUDING Diana Inherited Effects in Champion lineage!)
            let rangedBonus = 0;
            if (attacker.distant) {
              const rMatch = (attacker.effect ?? '').replace(/\*\*/g, '').replace(/\([^)]*\)/g, ' ').match(/\bRanged (\d+)\b/i);
              if (rMatch) rangedBonus += parseInt(rMatch[1], 10);
              if (attacker.types.includes('CHAMPION') && attacker.lineageCards && attacker.lineageCards.length > 1) {
                for (const lc of attacker.lineageCards.slice(0, -1)) {
                  const irMatch = (lc.effect ?? '').replace(/\*\*/g, '').replace(/\([^)]*\)/g, ' ').match(/Inherited Effect[\s\S]{0,30}\bRanged (\d+)\b/i);
                  if (irMatch) rangedBonus += parseInt(irMatch[1], 10);
                }
              }
            }
            // Inherited Effects in combat: Alice, Golden Queen (+1 power on Chessman Command) & Zander, Always Watching (+1 power vs rested defender)
            let inheritedCombatBonus = 0;
            const attackerChamp = attackerOwner?.field.find((c) => c.instanceId === attackerOwner.championInstanceId);
            const champLineage = attackerChamp ? [attackerChamp, ...(attackerChamp.lineageCards ?? [])] : [];
            if (
              attackCard &&
              hasKeyword(attackCard, 'Command') &&
              (attackCard.subtypes.includes('CHESSMAN') || attacker.subtypes.includes('CHESSMAN')) &&
              champLineage.some((lc) => lc.slug === 'alice-golden-queen')
            ) {
              inheritedCombatBonus += 1;
            }
            if (
              attacker.types.includes('CHAMPION') &&
              defender.rested &&
              champLineage.some((lc) => lc.slug === 'zander-always-watching')
            ) {
              inheritedCombatBonus += 1;
            }
            // Official Keyword #43: Commanded Will N (+N power when attacking with a Command card)
            let cmdWillBonus = 0;
            if (attackCard && hasKeyword(attackCard, 'Command')) {
              const cwMatch = (attacker.effect ?? '').replace(/\*\*/g, '').replace(/\([^)]*\)/g, ' ').match(/\bCommanded Will (\d+)\b/i);
              if (cwMatch) cmdWillBonus = parseInt(cwMatch[1], 10);
            }
            const linkAtkBonus =
              (attackerOwner ? getLinkedBuffs(attackerOwner, attacker).powerDelta : 0) +
              (attackerOwner && weapon ? getLinkedBuffs(attackerOwner, weapon).powerDelta : 0);
            const atkPower =
              Math.max(0, baseAttackerPower + attacker.powerMod) +
              weaponPower +
              attackCardPower +
              rangedBonus +
              cmdWillBonus +
              linkAtkBonus +
              inheritedCombatBonus;
            const atkSourceName = attackCard
              ? attackCard.name
              : weapon
                ? `${attacker.name} (${weapon.name})`
                : attacker.name;

            // Official Keyword #38 (Cleave) & #39 (Multistrike N): resolve combat against all targets!
            const combatTargets: CardInstance[] = state.combat.isCleave
              ? defenderFound.player.field.filter(
                  (u) =>
                    u.types.includes('CHAMPION') ||
                    u.types.includes('ALLY') ||
                    (u.types.includes('DOMAIN') && u.life !== null)
                )
              : [
                  defender,
                  ...((state.combat.extraDefenderIds ?? [])
                    .map((eid) => defenderFound.player.field.find((u) => u.instanceId === eid))
                    .filter((u): u is CardInstance => u !== undefined && u.instanceId !== defender.instanceId)),
                ];

            const critN = state.combat.criticalValue ?? 0;
            if (atkPower > 0) {
              for (const tgt of combatTargets) {
                if (critN > 0 && combatTargets.length === 1) {
                  if (defenderFound.player.hand.length >= critN) {
                    this.openChoice(
                      state,
                      defenderFound.player.id,
                      'critical-discard',
                      `Critical ${critN}（爆擊判定）`,
                      `${atkSourceName} 具有「Critical ${critN}」！即將造成 ${atkPower} 點戰鬥傷害。\n是否棄掉 ${critN} 張手牌阻止爆擊？否則將承受雙倍（${atkPower * 2} 點）戰鬥傷害！`,
                      [
                        { id: 'discard', label: `棄掉 ${critN} 張手牌（承受 ${atkPower} 點傷害）` },
                        { id: 'double', label: `不棄牌（承受雙倍 ${atkPower * 2} 點傷害）` },
                      ],
                      {
                        criticalN: critN,
                        targetInstanceId: tgt.instanceId,
                        baseDamage: atkPower,
                        sourceName: atkSourceName,
                      }
                    );
                  } else {
                    this.addLog(
                      state,
                      `Critical ${critN}: opponent lacks ${critN} cards to discard -> doubled damage (${atkPower * 2})!`,
                      `爆擊 Critical ${critN}：對手手牌不足 ${critN} 張，自動造成雙倍戰鬥傷害（${atkPower * 2} 點）！`,
                      attacker.controllerId
                    );
                    this.dealDamage(state, tgt.instanceId, atkPower * 2, atkSourceName, true);
                  }
                } else {
                  this.dealDamage(state, tgt.instanceId, atkPower, atkSourceName, true);
                }
              }
              // Official ALL On Hit triggers (supports Shadow's Twin "[Class Bonus] On Hit triggered an additional time"!)
              const onHitTimes =
                weapon?.slug === 'shadows-twin' && attackerOwner && matchesClassBonus(attackerOwner, weapon)
                  ? 2
                  : 1;
              for (let ht = 0; ht < onHitTimes; ht++) {
                const atkClean = (attacker.effect ?? '').replace(/\*\*/g, '').replace(/\*(.*?)\*/g, '$1');
                for (const hm of atkClean.matchAll(/On Hit\s*:\s*([^\n]+)/gi)) {
                  this.resolveTriggerClause(state, attacker, attacker.controllerId, hm[1].trim(), onHitTimes > 1 ? `On Hit #${ht + 1}` : 'On Hit');
                }
                if (weapon) {
                  const wClean = (weapon.effect ?? '').replace(/\*\*/g, '').replace(/\*(.*?)\*/g, '$1');
                  for (const wm of wClean.matchAll(/On Hit\s*:\s*([^\n]+)/gi)) {
                    this.resolveTriggerClause(state, weapon, weapon.controllerId, wm[1].trim(), onHitTimes > 1 ? `On Hit #${ht + 1}` : 'On Hit');
                  }
                }
                if (attackCard) {
                  const acClean = (attackCard.effect ?? '').replace(/\*\*/g, '').replace(/\*(.*?)\*/g, '$1');
                  for (const acm of acClean.matchAll(/On Hit\s*:\s*([^\n]+)/gi)) {
                    this.resolveTriggerClause(state, attackCard, attacker.controllerId, acm[1].trim(), onHitTimes > 1 ? `On Hit #${ht + 1}` : 'On Hit');
                  }
                }
              }
              if (combatTargets.some((t) => t.zone === 'graveyard')) {
                const atkClean = (attacker.effect ?? '').replace(/\*\*/g, '').replace(/\*(.*?)\*/g, '$1');
                for (const km of atkClean.matchAll(/On (?:Ally )?Kill\s*:\s*([^\n]+)/gi)) {
                  this.resolveTriggerClause(state, attacker, attacker.controllerId, km[1].trim(), 'On Kill');
                }
                if (attackCard) {
                  const acClean = (attackCard.effect ?? '').replace(/\*\*/g, '').replace(/\*(.*?)\*/g, '$1');
                  for (const acKm of acClean.matchAll(/On (?:Ally )?Kill\s*:\s*([^\n]+)/gi)) {
                    this.resolveTriggerClause(state, attackCard, attacker.controllerId, acKm[1].trim(), 'On Kill');
                  }
                }
              }
            }

            // Official Weapon Durability Rule: remove 1 durability counter during Combat Damage step (even if damage is 0/prevented!)
            if (weapon && weapon.zone === 'field' && weapon.durability !== null && weapon.durability > 0) {
              const curDur = weapon.counters['durability'] ?? weapon.durability;
              weapon.counters['durability'] = Math.max(0, curDur - 1);
              this.addLog(
                state,
                `${weapon.name} lost 1 durability (${weapon.counters['durability']} remaining).`,
                `${weapon.nameZh} 消耗 1 點耐久度（剩餘 ${weapon.counters['durability']}）！`,
                weapon.controllerId
              );
              this.checkStateBasedActions(state);
            }

            // Official Retaliation Rule: Defending Ally (plus any non-defending Ambush Allies) retaliates; rests as cost UNLESS Steadfast!
            const retaliators: CardInstance[] = [];
            for (const tgt of combatTargets) {
              if (tgt.zone === 'field' && tgt.types.includes('ALLY') && (!tgt.rested || hasKeyword(tgt, 'Steadfast'))) {
                retaliators.push(tgt);
              }
            }
            for (const amb of defenderFound.player.field) {
              if (
                amb.zone === 'field' &&
                amb.types.includes('ALLY') &&
                hasKeyword(amb, 'Ambush') &&
                !retaliators.some((r) => r.instanceId === amb.instanceId) &&
                (!amb.rested || hasKeyword(amb, 'Steadfast'))
              ) {
                retaliators.push(amb);
              }
            }
            for (const ret of retaliators) {
              const retPower = Math.max(0, (ret.power ?? 0) + ret.powerMod);
              const retortMatch = (ret.effect ?? '').replace(/\*\*/g, '').match(/\bRetort (\d+)\b/i);
              const retortBonus = retortMatch ? parseInt(retortMatch[1], 10) : 0;
              if (retPower + retortBonus > 0 && attacker.zone === 'field') {
                if (!hasKeyword(ret, 'Steadfast')) {
                  ret.rested = true; // Official GA Rule: Non-Steadfast ally rests to retaliate!
                }
                this.dealDamage(state, attacker.instanceId, retPower + retortBonus, ret.name, true);
              }
            }

            // Move resolved Attack card from Intent to Graveyard (or Banishment if Ephemeral)
            if (attackCard && attackerOwner) {
              const dest: ZoneName = attackCard.ephemeral ? 'banishment' : 'graveyard';
              attackCard.zone = dest;
              attackCard.ephemeral = false;
              attackerOwner[dest].push(attackCard);
            }
          }
        }
        state.combat = null;
        state.phase = 'MAIN';
        state.priorityPlayerId = active.id;
        break;
      }
      case 'MAIN': {
        state.phase = 'END';
        // Official Clean-up: Temporary damage marked on Allies is removed, and EOT modifiers expire
        state.preventDamageByName = [];
        for (const pid of state.playerOrder) {
          for (const c of state.players[pid].field) {
            c.powerMod = 0;
            c.preventDamage = 0;
            c.onAttackExtraTriggers = 0;
            c.doubleOnAttackUntilTurn = undefined;
            if (c.types.includes('ALLY') && !c.types.includes('CHAMPION')) {
              c.damage = 0;
            }
          }
        }
        this.addLog(state, `${active.name}: End Phase.`, `${active.name}：結束階段。`, active.id);
        // Return suppressed objects at the beginning of End Phase
        for (const pid of state.playerOrder) {
          const pl = state.players[pid];
          for (let i = pl.banishment.length - 1; i >= 0; i--) {
            if (pl.banishment[i].returnAtNextEndPhase) {
              const [ret] = pl.banishment.splice(i, 1);
              ret.returnAtNextEndPhase = false;
              ret.rested = false;
              ret.damage = 0;
              ret.zone = 'field';
              pl.field.push(ret);
              this.addLog(
                state,
                `${ret.name} returned to field from Suppress.`,
                `${ret.nameZh} 從壓制（Suppress）狀態返回戰場！`,
                pid
              );
            }
          }
        }
        // Trigger: Fabled Azurite Fatestone ("[Guo Jia Bonus] At the beginning of your end phase, you may banish 1 card at random from memory. If you do, draw 1 card.")
        if (active.field.some((c) => c.slug === 'fabled-azurite-fatestone')) {
          const champ = active.field.find((c) => c.instanceId === active.championInstanceId);
          if (champ && /Guo Jia/i.test(champ.name)) {
            if (active.memory.length > 0) {
              this.openChoice(
                state,
                active.id,
                'fabled-azurite-fatestone-end',
                'Fabled Azurite Fatestone',
                '【結束階段】是否從記憶區隨機放逐 1 張牌並抽 1 張牌？（放逐記憶區牌同時會放置 1 個 quest 指示物）',
                [
                  { id: 'yes', label: '是，從記憶區隨機放逐 1 張並抽 1 張牌' },
                  { id: 'no', label: '否，跳過此效果' },
                ]
              );
            } else {
              this.addLog(
                state,
                'Fabled Azurite Fatestone (End Phase): Memory is empty.',
                'Fabled Azurite Fatestone【結束階段】：記憶區目前沒有牌，未觸發放逐抽牌。',
                active.id
              );
            }
          }
        }
        // Huaji of Heaven's Rise: "[Class Bonus] At the beginning of your end phase, if your champion is exia element, you may pay (3). If you do, transform CARDNAME."
        const huaji = active.field.find((c) => c.slug === 'huaji-of-heavens-rise');
        if (huaji && matchesClassBonus(active, huaji)) {
          const ch = active.field.find((c) => c.instanceId === active.championInstanceId);
          if (ch && ch.elements.some((e) => e.toUpperCase() === 'EXIA') && active.hand.length >= 3) {
            this.openChoice(
              state,
              active.id,
              'you-may-transform',
              "Huaji of Heaven's Rise",
              "【結束階段】你的勇者具有 Exia 屬性！是否支付 (3) 將 Huaji of Heaven's Rise 轉化翻面為 Huaji of Abyssal Fall？",
              [
                { id: 'yes', label: '是，支付 (3) 並轉化翻面' },
                { id: 'no', label: '否，保持現狀' },
              ],
              { sourceInstanceId: huaji.instanceId, costType: 'pay_3' }
            );
          }
        }
        const activeChampEnd = active.field.find((c) => c.instanceId === active.championInstanceId);
        // Ciel, Loyal Valet Inherited Effect: at beginning of end phase, may banish a card from graveyard or hand with an omen counter
        if (
          activeChampEnd &&
          (activeChampEnd.slug === 'ciel-loyal-valet' ||
            (activeChampEnd.lineageCards ?? []).some((lc) => lc.slug === 'ciel-loyal-valet')) &&
          !active.pendingDeckView &&
          (active.graveyard.length > 0 || active.hand.length > 0)
        ) {
          this.openCardSelect(
            state,
            active.id,
            'ciel-valet-omen',
            'Ciel, Loyal Valet【繼承效果】（結束階段：可從墓地或手牌選 1 張放逐並放 1 個 omen 指示物）',
            [...active.graveyard, ...active.hand],
            0,
            1
          );
        }
        // Diao Chan, Dreaming Wish Inherited Effect: at beginning of end phase, top up glimmer counters to phantasia count
        if (
          activeChampEnd &&
          (activeChampEnd.slug === 'diao-chan-dreaming-wish' ||
            activeChampEnd.lineage?.includes('Diao Chan, Dreaming Wish'))
        ) {
          const phanCnt = active.field.filter((c) => c.types.includes('PHANTASIA')).length;
          const curGlimmer = activeChampEnd.counters['glimmer'] ?? 0;
          if (curGlimmer < phanCnt) {
            activeChampEnd.counters['glimmer'] = phanCnt;
            this.addLog(
              state,
              `Diao Chan, Dreaming Wish: set glimmer counters to ${phanCnt} (matching Phantasias).`,
              `Diao Chan, Dreaming Wish【結束階段】：將 glimmer 指示物補充至 ${phanCnt} 個（等同場上幻象數）！`,
              active.id
            );
          }
        }
        // Official Vigor ruling: Units with Vigor (including Link-granted Vigor like GustTech Shield) wake up at the beginning of your End Phase
        for (const c of active.field) {
          if (c.rested && (hasKeyword(c, 'Vigor') || getLinkedBuffs(active, c).keywords.includes('vigor'))) {
            c.rested = false;
            this.addLog(state, `${c.name} woke up due to Vigor.`, `${c.nameZh} 因「活力 (Vigor)」於結束階段甦醒。`, active.id);
          }
          // Official Keyword #58: Agility N (Return N cards from memory to hand at beginning of End Phase)
          const agilMatch = (c.effect ?? '').replace(/\*\*/g, '').replace(/\([^)]*\)/g, ' ').match(/\bAgility (\d+)\b/i);
          if (agilMatch) {
            const n = parseInt(agilMatch[1], 10);
            let moved = 0;
            while (moved < n && active.memory.length > 0) {
              const mCard = active.memory.shift()!;
              mCard.zone = 'hand';
              active.hand.push(mCard);
              moved++;
            }
            if (moved > 0) {
              this.addLog(
                state,
                `${c.name} (Agility ${n}): returned ${moved} card(s) from memory to hand.`,
                `${c.nameZh}（Agility ${n}）：於結束階段將 ${moved} 張牌從記憶區拿回手牌！`,
                active.id
              );
            }
          }
        }
        if ((active.agilityThisTurn ?? 0) > 0) {
          let moved = 0;
          while (moved < (active.agilityThisTurn ?? 0) && active.memory.length > 0) {
            const mCard = active.memory.shift()!;
            mCard.zone = 'hand';
            active.hand.push(mCard);
            moved++;
          }
          if (moved > 0) {
            this.addLog(
              state,
              `${active.name} (Agility ${active.agilityThisTurn}): returned ${moved} card(s) from memory to hand.`,
              `${active.name}（Agility ${active.agilityThisTurn}）：結束階段從記憶區拿回 ${moved} 張手牌！`,
              active.id
            );
          }
        }
        state.priorityPlayerId = active.id;
        break;
      }
      case 'END': {
        // Switch turn & clear end-of-turn empower counters, Distant status, damagedSinceLastTurn, turn tracking, stale reveals & expired named card taxes
        state.revealedCards = null;
        active.materializedThisTurn = false;
        active.materializeCountThisTurn = 0;
        active.playedTypesThisTurn = [];
        active.leveledUpThisTurn = false;
        active.agilityThisTurn = 0;
        state.negatedThisTurn = false;
        for (const c of active.field) {
          c.distant = false;
          c.damagedSinceLastTurn = false;
        }
        const activeChamp = active.field.find((c) => c.instanceId === active.championInstanceId);
        if (activeChamp && (activeChamp.counters['empower'] ?? 0) > 0) {
          activeChamp.counters['empower'] = 0;
        }
        state.activePlayerId = nextPlayerId;
        state.priorityPlayerId = nextPlayerId;
        state.turnNumber += 1;

        // Clear Kingdom's Divide taxes expiring at beginning of nextPlayerId's turn
        if (state.namedCardTaxes?.length) {
          state.namedCardTaxes = state.namedCardTaxes.filter(
            (t) => t.expiresOnTurnOfPlayerId !== nextPlayerId
          );
        }

        const nextPlayer = state.players[nextPlayerId];
        // Official GA Rule: Turn 2 (second player's first turn) SKIPS Wake Up, Materialize, and Recollection -> goes directly to Draw (draw 1) -> Main, and CAN attack!
        if (state.turnNumber === 2) {
          state.phase = 'DRAW';
          this.drawCards(state, nextPlayerId, 1);
          this.addLog(
            state,
            `Turn 2 (${nextPlayer.name}'s first turn): Skips Wake Up, Materialize, and Recollection phases per official rules -> Draw Phase (drew 1 card; may attack this turn).`,
            `第 2 回合（後攻首回合）：依官方規則跳過甦醒／物質化／回憶階段，直接進入抽牌階段並抽 1 張牌（本回合可宣告攻擊）！`,
            nextPlayerId
          );
        } else {
          state.phase = 'WAKE_UP';
          for (const c of nextPlayer.field) {
            c.rested = false;
          }
          this.addLog(
            state,
            `Turn ${state.turnNumber}: ${nextPlayer.name}'s turn begins (Wake Up).`,
            `第 ${state.turnNumber} 回合：輪到 ${nextPlayer.name}（甦醒階段）。`,
            nextPlayerId
          );
        }
        break;
      }
      default: {
        state.phase = 'MAIN';
        state.priorityPlayerId = active.id;
      }
    }
  }

  static manualAction(
    state: GameState,
    playerId: string,
    action:
      | { type: 'DRAW'; count: number }
      | { type: 'TOGGLE_REST'; instanceId: string }
      | { type: 'ADJUST_DAMAGE'; instanceId: string; delta: number }
      | { type: 'ADJUST_POWER'; instanceId: string; delta: number }
      | { type: 'MOVE_CARD'; instanceId: string; toZone: ZoneName }
  ): { ok: boolean; error?: string } {
    const player = state.players[playerId];
    if (!player) return { ok: false, error: 'Player not found.' };

    switch (action.type) {
      case 'DRAW': {
        this.drawCards(state, playerId, action.count);
        this.addLog(state, `${player.name} manually drew ${action.count} card(s).`, `${player.name} 手動抽了 ${action.count} 張牌。`, playerId);
        return { ok: true };
      }
      case 'TOGGLE_REST': {
        const found = this.findCardAnywhere(state, action.instanceId);
        if (!found || found.zone !== 'field') return { ok: false, error: 'Card not on field.' };
        found.card.rested = !found.card.rested;
        return { ok: true };
      }
      case 'ADJUST_DAMAGE': {
        const found = this.findCardAnywhere(state, action.instanceId);
        if (!found || found.zone !== 'field') return { ok: false, error: 'Card not on field.' };
        found.card.damage = Math.max(0, found.card.damage + action.delta);
        this.checkStateBasedActions(state);
        return { ok: true };
      }
      case 'ADJUST_POWER': {
        const found = this.findCardAnywhere(state, action.instanceId);
        if (!found || found.zone !== 'field') return { ok: false, error: 'Card not on field.' };
        found.card.powerMod += action.delta;
        return { ok: true };
      }
      case 'MOVE_CARD': {
        const found = this.findCardAnywhere(state, action.instanceId);
        if (!found) return { ok: false, error: 'Card not found.' };
        found.player[found.zone].splice(found.index, 1);
        found.card.zone = action.toZone;
        found.card.rested = false;
        found.player[action.toZone].push(found.card);
        this.addLog(
          state,
          `${player.name} moved ${found.card.name} to ${action.toZone}.`,
          `${player.name} 將 ${found.card.nameZh} 移動至 ${action.toZone}。`,
          playerId
        );
        return { ok: true };
      }
    }
  }
}
