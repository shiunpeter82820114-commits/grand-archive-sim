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
  getActivatedAbility,
  getCardDataFromCache,
  getTargetRequirement,
  hasEnabledElements,
  hasKeyword,
  resolveAutomaticEffect,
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
        field.push(champ);
        championInstanceId = champ.instanceId;
      }

      // Opening hand: 7 cards
      const hand = shuffledMain.splice(0, 7).map((c) => ({ ...c, zone: 'hand' as ZoneName }));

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
        pendingDeckView: null,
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
    player.pendingChoice = {
      id: uuid(),
      slug,
      sourceName,
      prompt,
      options,
      payload,
    };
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
      banishFromMemory: (pid, idxs) => this.banishFromMemory(state, pid, idxs),
      levelUpChampion: (pid) => this.levelUpChampion(state, pid),
      transformCard: (tid, wakeUp) => this.transformCard(state, tid, wakeUp),
      restUnit: (tid, r) => this.restUnit(state, tid, r),
      destroyOrBanish: (tid, z) => this.moveUnitToZone(state, tid, z),
      addLog: (en, zh, pid) => this.addLog(state, en, zh, pid),
    };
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

    if (slug === 'frostbind-opp') {
      const targetStackId = typeof payload?.targetStackId === 'string' ? payload.targetStackId : '';
      const casterId = typeof payload?.casterId === 'string' ? payload.casterId : '';
      if (optionId === 'pay_2' && player.hand.length >= 2) {
        const moved = player.hand.splice(0, 2);
        for (const c of moved) {
          c.zone = 'memory';
          player.memory.push(c);
        }
        this.addLog(
          state,
          `${player.name} paid (2) to prevent Frostbind negate.`,
          `${player.name} 支付了 (2)（放 2 張進記憶區），保住堆疊上的卡牌不被反擊！`,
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
          this.addLog(
            state,
            `Frostbind negated and banished ${negated.name}!`,
            `Frostbind 反擊並放逐了 ${negated.nameZh}！`,
            casterId || playerId
          );
        }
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
    player.pendingDeckView = {
      id: uuid(),
      sourceName,
      mode,
      cards,
      drawAfter,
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
    bottomIds: string[] = []
  ): { ok: boolean; error?: string } {
    const player = state.players[playerId];
    if (!player || !player.pendingDeckView) {
      return { ok: false, error: '目前沒有待處理的牌庫檢視。' };
    }
    const { cards, drawAfter, sourceName, mode, maxSelect, slug, payload } = player.pendingDeckView;
    const byId = new Map(cards.map((c) => [c.instanceId, c]));

    if (mode === 'SELECT_CARDS') {
      const limit = maxSelect ?? cards.length;
      const chosenIds = topIds.slice(0, limit);
      player.pendingDeckView = null;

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
        const movedNames: string[] = [];
        for (const id of chosenIds) {
          const mIdx = player.memory.findIndex((c) => c.instanceId === id);
          if (mIdx >= 0) {
            const [c] = player.memory.splice(mIdx, 1);
            c.zone = 'mainDeck';
            player.mainDeck.push(c);
            movedNames.push(c.nameZh || c.name);
          }
        }
        if (movedNames.length > 0) {
          this.drawIntoMemory(state, playerId, movedNames.length);
          this.addLog(
            state,
            `Fractal of Refreshment put ${movedNames.length} water card(s) on bottom of deck and drew ${movedNames.length} into memory.`,
            `Fractal of Refreshment 將 ${movedNames.length} 張水屬性牌（${movedNames.join('、')}）放到牌庫底，並抽了 ${movedNames.length} 張牌放入記憶區！`,
            playerId
          );
        } else {
          this.addLog(state, 'Fractal of Refreshment: chose 0 cards.', 'Fractal of Refreshment：選擇不放回牌庫底。', playerId);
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
          const cost = calculateEffectiveCost(player, spell, 'PLAY_CARD');
          const have = champ.counters['glimmer'] ?? 0;
          if (have < cost) {
            return { ok: false, error: `glimmer 指示物不足（需要 ${cost}，目前 ${have}）！` };
          }
          champ.counters['glimmer'] = have - cost;
          player.memory.splice(mIdx, 1);
          spell.activatedFromMemory = true;
          spell.zone = 'field';
          const oppId = state.playerOrder.find((id) => id !== playerId);
          const oppChampId = oppId ? state.players[oppId]?.championInstanceId : null;
          const targetIds = oppChampId ? [oppChampId] : [];
          const stackItem: StackItem = {
            id: uuid(),
            sourceInstanceId: spell.instanceId,
            slug: spell.slug,
            name: spell.name,
            nameZh: spell.nameZh,
            controllerId: playerId,
            kind: 'CARD',
            targetIds,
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
    this.triggerAngelicChannelingReturn(state, playerId, nextChamp);
    this.checkStateBasedActions(state);
    return true;
  }

  static dealDamage(state: GameState, targetInstanceId: string, amount: number, sourceName: string): void {
    const found = this.findCardAnywhere(state, targetInstanceId);
    if (!found || found.zone !== 'field') return;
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
      this.addLog(
        state,
        `${sourceName} dealt ${finalDmg} damage to ${found.card.name}.`,
        `${sourceName} 對 ${found.card.nameZh} 造成了 ${finalDmg} 點傷害。`,
        found.player.id
      );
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

      for (const card of player.field) {
        if (hasKeyword(card, 'Immortality')) continue; // Immortality: cannot die from <= 0 life or go to graveyard
        const totalLife = (card.life ?? 0) + card.lifeMod;
        if (card.types.includes('CHAMPION')) {
          if (totalLife > 0 && card.damage >= totalLife) {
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
          deadAllies.push(card);
        }
      }

      for (const ally of deadAllies) {
        const idx = player.field.findIndex((c) => c.instanceId === ally.instanceId);
        if (idx >= 0) {
          player.field.splice(idx, 1);
          const destZone = ally.ephemeral ? 'banishment' : 'graveyard';
          ally.zone = destZone;
          ally.ephemeral = false;
          ally.damage = 0;
          ally.powerMod = 0;
          ally.lifeMod = 0;
          ally.rested = false;
          player[destZone].push(ally);
          this.addLog(
            state,
            `${ally.name} was destroyed and sent to ${destZone === 'banishment' ? 'Banishment (Ephemeral)' : 'Graveyard'}.`,
            `${ally.nameZh} 被摧毀並進入${destZone === 'banishment' ? '放逐區（Ephemeral）' : '墓地'}。`,
            pid
          );
          // Official On Death / On Destroy trigger
          const deathMatch = (ally.effect ?? '').match(/(?:On Death|On Destroy)\s*:\s*([^\n]+)/i);
          if (deathMatch) {
            this.resolveTriggerClause(state, ally, pid, deathMatch[1], 'On Death');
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
    label: string
  ): void {
    const dummyItem: StackItem = {
      id: uuid(),
      sourceInstanceId: source.instanceId,
      slug: source.slug,
      name: `${source.name} (${label})`,
      nameZh: `${source.nameZh}（${label}）`,
      controllerId,
      kind: 'TRIGGER',
      targetIds: [],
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
    toZone: 'graveyard' | 'banishment' | 'hand' | 'memory'
  ): void {
    const found = this.findCardAnywhere(state, targetInstanceId);
    if (!found) return;
    // Official GA Rule: Champions cannot be destroyed, banished, or returned to hand/memory from the field
    if (found.card.types.includes('CHAMPION')) return;
    // Official GA Rule: Immortality objects cannot be destroyed or sent to Graveyard from the field
    if (toZone === 'graveyard' && found.zone === 'field' && hasKeyword(found.card, 'Immortality')) return;
    // Official GA Rule: If an ephemeral object would leave the field, banish it instead
    let finalZone: ZoneName = found.zone === 'field' && found.card.ephemeral ? 'banishment' : toZone;
    // Official Renewable ruling: If a Renewable object would be banished from field, put it into owner's Material Deck instead
    if (finalZone === 'banishment' && found.zone === 'field' && hasKeyword(found.card, 'Renewable')) {
      finalZone = 'materialDeck';
    }
    found.player[found.zone].splice(found.index, 1);
    found.card.zone = finalZone;
    found.card.ephemeral = false;
    found.card.rested = false;
    found.card.damage = 0;
    found.card.powerMod = 0;
    found.player[finalZone].push(found.card);
    this.addLog(
      state,
      `${found.card.name} moved to ${finalZone}.`,
      `${found.card.nameZh} 移動至 ${finalZone}${finalZone === 'banishment' && toZone !== 'banishment' ? '（Ephemeral 替代放逐）' : ''}。`,
      found.player.id
    );
  }

  static payCosts(
    state: GameState,
    playerId: string,
    handCostIds: string[],
    floatingGraveyardIds: string[],
    requiredCost: number,
    reservableIds: string[] = []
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

    // Validate floating memory graveyard cards
    for (const id of floatingGraveyardIds) {
      const card = player.graveyard.find((c) => c.instanceId === id);
      if (!card || !hasKeyword(card, 'Floating Memory')) {
        return { ok: false, error: 'Selected graveyard card does not have Floating Memory.' };
      }
    }

    // Validate Reservable field objects
    for (const id of reservableIds) {
      const obj = player.field.find((c) => c.instanceId === id);
      if (!obj || obj.rested || !hasKeyword(obj, 'Reservable')) {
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

    for (const id of floatingGraveyardIds) {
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
    reservableIds: string[] = []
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
    let fromZone: 'hand' | 'banishment' = 'hand';
    let cardIdx = player.hand.findIndex((c) => c.instanceId === cardInstanceId);
    if (cardIdx < 0) {
      cardIdx = player.banishment.findIndex((c) => c.instanceId === cardInstanceId && c.playableFromBanishment);
      if (cardIdx >= 0) fromZone = 'banishment';
    }
    if (cardIdx < 0) return { ok: false, error: 'Card not in hand.' };

    const card = fromZone === 'hand' ? player.hand[cardIdx] : player.banishment[cardIdx];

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

    const reserveCost = calculateEffectiveCost(player, card, 'PLAY_CARD');
    if (handCostIds.includes(cardInstanceId)) {
      return { ok: false, error: 'Cannot use the card being played to pay its own cost.' };
    }

    // Target validation (e.g. Byakko's Command requires Beast ally, Displace requires Ally)
    const targetReq = getTargetRequirement(card.effect, 'PLAY_CARD');
    if (targetReq.needsTarget) {
      const allFieldUnits = state.playerOrder.flatMap((pid) =>
        state.players[pid].field.map((u) => ({ u, pid }))
      );
      const isValidTarget = (u: CardInstance, pid: string) => {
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
        if (!tf || tf.zone !== 'field' || !isValidTarget(tf.card, tf.player.id)) {
          return { ok: false, error: `選擇的目標不符合條件（需要：${targetReq.labelZh}）！` };
        }
      } else if (targetReq.required && allFieldUnits.some(({ u, pid }) => isValidTarget(u, pid))) {
        return { ok: false, error: `此卡必須指定一個目標（${targetReq.labelZh}）！` };
      }
    }

    // Official Omnishroud / Spellshroud / Stealth targeting check
    for (const tid of targetIds) {
      const targetFound = this.findCardAnywhere(state, tid);
      if (targetFound && targetFound.player.id !== playerId) {
        if (hasKeyword(targetFound.card, 'Omnishroud')) {
          return { ok: false, error: `${targetFound.card.nameZh} 擁有「Omnishroud」，無法成為任何效果的目標！` };
        }
        if (hasKeyword(targetFound.card, 'Spellshroud')) {
          return { ok: false, error: `${targetFound.card.nameZh} 擁有「法術護罩 (Spellshroud)」，無法成為對手效果目標！` };
        }
        if (hasKeyword(targetFound.card, 'Stealth') && !hasKeyword(card, 'True Sight')) {
          return { ok: false, error: `${targetFound.card.nameZh} 擁有「潛行 (Stealth)」，需要「真視 (True Sight)」才能指定！` };
        }
      }
    }

    // Snapshot paid hand card elements for Imbue N checks before splicing
    const paidHandCards = handCostIds
      .map((id) => player.hand.find((c) => c.instanceId === id))
      .filter((c): c is CardInstance => Boolean(c));

    const payRes = this.payCosts(state, playerId, handCostIds, floatingGraveyardIds, reserveCost, reservableIds);
    if (!payRes.ok) return payRes;

    // Re-find card index after splicing cost cards
    const newIdx = player[fromZone].findIndex((c) => c.instanceId === cardInstanceId);
    const [played] = player[fromZone].splice(newIdx, 1);
    played.playableFromBanishment = false;
    played.ignoreElementalRequirements = false;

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
      payload: { card: played },
    };

    state.stack.push(stackItem);
    state.consecutivePasses = 0;
    this.addLog(state, stackItem.description, stackItem.descriptionZh, playerId);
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

    // Lineage check for Champions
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
    }

    const memoryCost = calculateEffectiveCost(player, card, 'MATERIALIZE');
    const payRes = this.payMemoryCost(state, playerId, memoryCost, floatingGraveyardIds);
    if (!payRes.ok) return payRes;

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
    targetInstanceId: string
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
    // Official Pride N ruling: Ally won't obey unless Champion level >= N (unless Beast + Byakko)
    const prideCheck = this.checkPrideObeys(player, attacker);
    if (!prideCheck.ok) return prideCheck;

    const opponentId = state.playerOrder.find((id) => id !== playerId);
    if (!opponentId) return { ok: false, error: 'No opponent.' };
    const opponent = state.players[opponentId];
    const target = opponent.field.find((c) => c.instanceId === targetInstanceId);
    if (!target) return { ok: false, error: 'Invalid attack target.' };

    // Official GA Rule: Only Champions, Allies, or Domains with life can be attacked (Weapons/Items/Regalia cannot be attacked!)
    const isAttackable =
      target.types.includes('CHAMPION') ||
      target.types.includes('ALLY') ||
      (target.types.includes('DOMAIN') && target.life !== null);
    if (!isAttackable) {
      return { ok: false, error: `${target.nameZh}（${target.types.join('/')}）不是可被攻擊的單位！` };
    }

    // Stealth check: cannot attack a unit with Stealth unless attacker has True Sight
    if (hasKeyword(target, 'Stealth') && !hasKeyword(attacker, 'True Sight')) {
      return { ok: false, error: `${target.nameZh} 擁有「潛行 (Stealth)」，沒有真視無法攻擊！` };
    }

    // Official Taunt ruling: Only AWAKE (!rested) units with Taunt force priority targeting; Unblockable ignores Taunt
    const tauntUnits = opponent.field.filter(
      (c) => (c.types.includes('CHAMPION') || c.types.includes('ALLY')) && !c.rested && hasKeyword(c, 'Taunt')
    );
    if (
      tauntUnits.length > 0 &&
      !hasKeyword(attacker, 'Taunt') &&
      !hasKeyword(attacker, 'True Sight') &&
      !hasKeyword(attacker, 'Unblockable')
    ) {
      if (!tauntUnits.some((u) => u.instanceId === targetInstanceId)) {
        return { ok: false, error: '對手場上有清醒的「嘲諷 (Taunt)」單位，必須優先攻擊嘲諷單位！' };
      }
    }

    attacker.rested = true;
    state.phase = 'COMBAT_DEFEND';
    state.combat = {
      attackerInstanceId,
      targetInstanceId,
      resolved: false,
    };
    state.priorityPlayerId = opponentId;
    state.consecutivePasses = 0;

    this.addLog(
      state,
      `${attacker.name} attacks ${target.name}!`,
      `${attacker.nameZh} 向 ${target.nameZh} 發起攻擊！`,
      playerId
    );

    // Official On Attack trigger
    if (attacker.slug === 'seiryuu-azure-dragon') {
      const champ = player.field.find((c) => c.instanceId === player.championInstanceId);
      if (champ && /Guo Jia/i.test(champ.name)) {
        this.openChoice(
          state,
          playerId,
          'seiryuu-azure-dragon-attack',
          'Seiryuu, Azure Dragon',
          '【郭嘉加成】【攻擊時】請選擇一項效果：',
          [
            { id: 'arcane_blast', label: '生成一張 Arcane Blast 並放逐之（放逐區中可無視屬性需求使用）' },
            { id: 'empower', label: '獲得 Empower X+2（X 為放逐區 arcane 屬性牌數量）' },
          ]
        );
        return { ok: true };
      }
    }
    const attackMatch = (attacker.effect ?? '').match(/On Attack:\s*([^\n]+)/i);
    if (attackMatch) {
      this.resolveTriggerClause(state, attacker, playerId, attackMatch[1], 'On Attack');
    }
    return { ok: true };
  }

  static activateAbility(
    state: GameState,
    playerId: string,
    cardInstanceId: string,
    targetIds: string[] = [],
    handCostIds: string[] = [],
    reservableIds: string[] = []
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
    const idx = player.field.findIndex((c) => c.instanceId === cardInstanceId);
    if (idx < 0) return { ok: false, error: 'Card not on your field.' };

    const card = player.field[idx];
    const prideCheck = this.checkPrideObeys(player, card);
    if (!prideCheck.ok) return prideCheck;
    for (const tid of targetIds) {
      const tf = this.findCardAnywhere(state, tid);
      if (tf && tf.player.id !== playerId && hasKeyword(tf.card, 'Omnishroud')) {
        return { ok: false, error: `${tf.card.nameZh} 擁有「Omnishroud」，無法成為任何效果的目標！` };
      }
    }
    const ability = getActivatedAbility(card, player);
    if (!ability) return { ok: false, error: '此卡沒有可自動發動的主動能力。' };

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
          calculateEffectiveCost(player, c, 'PLAY_CARD') <= glimmerHave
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
        if (/another target/i.test(ability.effectClause) && u.instanceId === card.instanceId) return false;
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
      champ.counters[ability.requiredCounter.type] = have - ability.requiredCounter.count;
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
    const curPlayer = state.players[playerId];
    if (curPlayer?.pendingChoice || curPlayer?.pendingDeckView) {
      return { ok: false, error: '請先完成目前的選擇視窗，再繼續讓過！' };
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
      state.priorityPlayerId = state.activePlayerId;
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
      if (card.types.includes('CHAMPION')) {
        const oldChampIdx = controller.field.findIndex(
          (c) => c.instanceId === controller.championInstanceId
        );
        if (oldChampIdx >= 0) {
          const oldChamp = controller.field[oldChampIdx];
          // Inherit damage, counters, lineage & lineageElements onto new Champion level
          card.damage = oldChamp.damage;
          card.counters = { ...oldChamp.counters };
          card.lineage = [...oldChamp.lineage, card.name];
          card.lineageElements = Array.from(
            new Set([...(oldChamp.lineageElements ?? oldChamp.elements), ...card.elements])
          );
          controller.field.splice(oldChampIdx, 1, card);
        } else {
          card.lineage = [card.name];
          card.lineageElements = [...card.elements];
          controller.field.push(card);
        }
        card.zone = 'field';
        controller.championInstanceId = card.instanceId;
      } else {
        card.zone = 'field';
        controller.field.push(card);
      }

      resolveAutomaticEffect(this.makeEffectContext(state, card, item, item.controllerId));
      if (card.types.includes('CHAMPION')) {
        this.triggerAngelicChannelingReturn(state, item.controllerId, card);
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
        card.zone = 'field';
        controller.field.push(card);
      } else {
        card.zone = 'graveyard';
        controller.graveyard.push(card);
      }

      resolveAutomaticEffect(this.makeEffectContext(state, card, item, item.controllerId));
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
        // Check beginning of recollection phase triggers (e.g. Optical Control, Incandescent Reliquary)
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
        state.priorityPlayerId = active.id;
        break;
      }
      case 'DRAW': {
        state.phase = 'MAIN';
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
        state.priorityPlayerId = active.id;
        break;
      }
      case 'COMBAT_DEFEND': {
        // Resolve Combat Damage
        if (state.combat) {
          const attacker = this.findCardAnywhere(state, state.combat.attackerInstanceId)?.card;
          const defenderId = state.combat.interceptorInstanceId ?? state.combat.targetInstanceId;
          const defender = this.findCardAnywhere(state, defenderId)?.card;
          if (attacker && defender) {
            const atkPower = Math.max(0, (attacker.power ?? 0) + attacker.powerMod);
            const defPower = Math.max(0, (defender.power ?? 0) + defender.powerMod);
            if (atkPower > 0) {
              this.dealDamage(state, defender.instanceId, atkPower, attacker.name);
              const hitMatch = (attacker.effect ?? '').match(/On Hit:\s*([^\n]+)/i);
              if (hitMatch) {
                this.resolveTriggerClause(state, attacker, attacker.controllerId, hitMatch[1], 'On Hit');
              }
              if (defender.zone === 'graveyard') {
                const killMatch = (attacker.effect ?? '').match(/On Kill:\s*([^\n]+)/i);
                if (killMatch) {
                  this.resolveTriggerClause(state, attacker, attacker.controllerId, killMatch[1], 'On Kill');
                }
              }
            }
            // Counter-damage only if defender is an Ally and awake (or has Steadfast)
            if (
              defPower > 0 &&
              defender.zone === 'field' &&
              defender.types.includes('ALLY') &&
              (!defender.rested || hasKeyword(defender, 'Steadfast'))
            ) {
              const retortMatch = (defender.effect ?? '').match(/\bRetort (\d+)\b/i);
              const retortBonus = retortMatch ? parseInt(retortMatch[1], 10) : 0;
              this.dealDamage(state, attacker.instanceId, defPower + retortBonus, defender.name);
            }
          }
        }
        state.combat = null;
        state.phase = 'MAIN';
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
        state.priorityPlayerId = active.id;
        break;
      }
      case 'MAIN': {
        state.phase = 'END';
        // Official Clean-up: Temporary damage marked on Allies is removed, and EOT modifiers expire
        for (const pid of state.playerOrder) {
          for (const c of state.players[pid].field) {
            c.powerMod = 0;
            c.preventDamage = 0;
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
        // Diao Chan, Dreaming Wish Inherited Effect: at beginning of end phase, top up glimmer counters to phantasia count
        const activeChampEnd = active.field.find((c) => c.instanceId === active.championInstanceId);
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
        // Official Vigor ruling: Units with Vigor wake up at the beginning of your End Phase
        for (const c of active.field) {
          if (c.rested && hasKeyword(c, 'Vigor')) {
            c.rested = false;
            this.addLog(state, `${c.name} woke up due to Vigor.`, `${c.nameZh} 因「活力 (Vigor)」於結束階段甦醒。`, active.id);
          }
        }
        // Note: In Grand Archive, Ephemeral objects do NOT sacrifice themselves at End Phase;
        // Ephemeral means "If this object would leave the field, banish it instead."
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
        state.priorityPlayerId = active.id;
        break;
      }
      case 'END': {
        // Switch turn & clear end-of-turn empower counters
        active.materializedThisTurn = false;
        active.materializeCountThisTurn = 0;
        const activeChamp = active.field.find((c) => c.instanceId === active.championInstanceId);
        if (activeChamp && (activeChamp.counters['empower'] ?? 0) > 0) {
          activeChamp.counters['empower'] = 0;
        }
        state.activePlayerId = nextPlayerId;
        state.priorityPlayerId = nextPlayerId;
        state.turnNumber += 1;

        const nextPlayer = state.players[nextPlayerId];
        // Official GA Rule: Only Turn 1 skips Wake Up/Materialize/Recollection/Draw; Turn 2 enters Wake Up -> Materialize normally!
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
        break;
      }
      default: {
        state.phase = 'MAIN';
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
