import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { CardData, CardInstance, GameState, PlayerState, StackItem } from '../types.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.resolve(__dirname, '../../data');
let cachedAllCardsMap: Map<string, CardData> | null = null;

export function getCardDataFromCache(slug: string): CardData | null {
  if (!cachedAllCardsMap) {
    cachedAllCardsMap = new Map();
    try {
      const p = path.join(DATA_DIR, 'cards-cache.json');
      if (fs.existsSync(p)) {
        const list = JSON.parse(fs.readFileSync(p, 'utf8')) as CardData[];
        for (const c of list) {
          cachedAllCardsMap.set(c.slug, c);
        }
      }
    } catch {
      // ignore
    }
  }
  return cachedAllCardsMap.get(slug) ?? null;
}

function getTokenCardData(slug: string): CardData | null {
  return getCardDataFromCache(slug);
}

export interface EffectContext {
  state: GameState;
  source?: CardInstance;
  stackItem: StackItem;
  controllerId: string;
  drawCards: (playerId: string, count: number) => void;
  drawIntoMemory: (playerId: string, count: number) => void;
  dealDamage: (targetInstanceId: string, amount: number, sourceName: string) => void;
  buffUnit: (targetInstanceId: string, powerDelta: number, lifeDelta: number) => void;
  healUnit: (targetInstanceId: string, amount: number) => void;
  addPreventDamage: (targetInstanceId: string, amount: number) => void;
  grantMaterialize: (playerId: string, count: number) => void;
  openDeckView: (playerId: string, count: number, mode: 'TOP_ONLY' | 'GLIMPSE' | 'CHOOSE_ONE_MEMORY', sourceName: string, drawAfter?: number) => void;
  openCardSelect: (
    playerId: string,
    slug: string,
    sourceName: string,
    cards: CardInstance[],
    minSelect: number,
    maxSelect: number,
    payload?: Record<string, unknown>
  ) => void;
  openChoice: (
    playerId: string,
    slug: string,
    sourceName: string,
    prompt: string,
    options: Array<{ id: string; label: string }>,
    payload?: Record<string, unknown>
  ) => void;
  banishFromMemory: (playerId: string, indices: number[]) => CardInstance[];
  levelUpChampion: (playerId: string) => boolean;
  transformCard: (targetInstanceId: string, wakeUp?: boolean) => boolean;
  restUnit: (targetInstanceId: string, rested: boolean) => void;
  destroyOrBanish: (targetInstanceId: string, toZone: 'graveyard' | 'banishment' | 'hand' | 'memory') => void;
  addLog: (en: string, zh: string, playerId?: string) => void;
}

export type EffectHandler = (ctx: EffectContext) => void;

const WORD_NUMS: Record<string, number> = {
  a: 1,
  an: 1,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
};

function parseNum(token: string): number {
  const low = token.toLowerCase();
  if (WORD_NUMS[low] !== undefined) return WORD_NUMS[low];
  const n = parseInt(low, 10);
  return Number.isNaN(n) ? 1 : n;
}

function stripMarkdown(text: string): string {
  return text.replace(/\*\*/g, '').replace(/\*(.*?)\*/g, '$1').replace(/\[POWER\]/gi, 'power');
}

export function hasKeyword(card: Pick<CardInstance, 'effect'>, keyword: string): boolean {
  if (!card.effect) return false;
  // Strip parenthetical reminder text e.g. "(unless permitted by true sight)" so it doesn't cause false keyword matches
  const withoutReminder = stripMarkdown(card.effect).replace(/\([^)]*\)/g, ' ');
  return new RegExp(`\\b${keyword}\\b`, 'i').test(withoutReminder);
}

export function matchesClassBonus(player: PlayerState, card: Pick<CardInstance, 'classes'>): boolean {
  const champ = player.field.find((c) => c.instanceId === player.championInstanceId);
  if (!champ || card.classes.length === 0) return false;
  return card.classes.some((cls) => champ.classes.includes(cls));
}

const PURE_ADVANCED_ELEMENTS = new Set([
  'ARCANE',
  'ASTRA',
  'CRUX',
  'LUXEM',
  'NEOS',
  'TERA',
  'UMBRA',
  'EXIA',
]);

const ADVANCED_ELEMENTS = new Set([...PURE_ADVANCED_ELEMENTS, 'EXALTED']);

export function getEnabledElements(player: PlayerState): Set<string> {
  const enabled = new Set<string>(['NORM']);
  const champ = player.field.find((c) => c.instanceId === player.championInstanceId);
  if (champ) {
    for (const el of champ.lineageElements ?? champ.elements) {
      enabled.add(el.toUpperCase());
    }
  }
  for (const f of player.field) {
    if (f.types.includes('DOMAIN')) {
      for (const el of f.elements) enabled.add(el.toUpperCase());
    }
  }
  // Exalted is enabled as long as you have another advanced element enabled
  for (const el of enabled) {
    if (PURE_ADVANCED_ELEMENTS.has(el)) {
      enabled.add('EXALTED');
      break;
    }
  }
  return enabled;
}

export function hasEnabledElements(
  player: PlayerState,
  card: Pick<CardInstance, 'elements' | 'effect'> & {
    subtypes?: string[];
    ignoreElementalRequirements?: boolean;
  }
): { ok: boolean; missing: string[] } {
  if (card.ignoreElementalRequirements) {
    return { ok: true, missing: [] };
  }
  if (
    card.subtypes?.includes('DISTORTION') &&
    player.field.some((f) => f.slug === 'the-looking-glass')
  ) {
    return { ok: true, missing: [] };
  }
  const text = stripMarkdown(card.effect ?? '');
  if (/ignore this card['’]s elemental requirements/i.test(text)) {
    // e.g. Harness Lightning / Seiryuu's Command: if controlling an arcane Shenju ally
    const hasArcaneShenju = player.field.some(
      (u) =>
        u.types.includes('ALLY') &&
        u.elements.includes('ARCANE') &&
        u.subtypes.includes('SHENJU')
    );
    if (hasArcaneShenju) return { ok: true, missing: [] };
  }

  const enabled = getEnabledElements(player);
  const missing = card.elements
    .map((e) => e.toUpperCase())
    .filter((el) => el !== 'NORM' && !enabled.has(el));
  return { ok: missing.length === 0, missing };
}

export function calculateEffectiveCost(
  player: PlayerState,
  card: Pick<CardInstance, 'costReserve' | 'costMemory' | 'classes' | 'elements' | 'effect' | 'types' | 'subtypes'>,
  mode: 'PLAY_CARD' | 'MATERIALIZE'
): number {
  let cost = mode === 'MATERIALIZE' ? (card.costMemory ?? 0) : (card.costReserve ?? 0);
  const text = stripMarkdown(card.effect ?? '');
  const champ = player.field.find((c) => c.instanceId === player.championInstanceId);
  const isSpell = card.subtypes?.includes('SPELL') ?? false;
  const effectiveLv = (champ?.level ?? 0) + (isSpell ? (champ?.counters['empower'] ?? 0) : 0);
  const targetVerb = mode === 'MATERIALIZE' ? 'materialize' : 'activate';

  for (const rawLine of text.split(/\n+/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const bonus = checkLineBonusConditions(player, card as Pick<CardInstance, 'classes' | 'elements' | 'effect'>, line);
    if (!bonus.ok) continue;
    const clean = bonus.strippedLine;

    // 1. Efficiency (reduced by effective Champion Level, including Empower on Spells)
    if (/\bEfficiency\b/i.test(clean)) {
      cost -= effectiveLv;
    }

    // 2. "This card costs X less to activate/materialize for each <el> card in your banishment/graveyard"
    const perZoneMatch = clean.match(
      new RegExp(`this card costs (\\d+) less to ${targetVerb} for each (\\w+) element card in your (banishment|graveyard)`, 'i')
    );
    if (perZoneMatch) {
      const per = parseInt(perZoneMatch[1], 10);
      const el = perZoneMatch[2].toUpperCase();
      const zone = perZoneMatch[3].toLowerCase() as 'banishment' | 'graveyard';
      const count = player[zone].filter((c) => c.elements.some((e) => e.toUpperCase() === el)).length;
      cost -= per * count;
      continue;
    }

    // 3. "This card costs X less to materialize for each <subtype> ally you control"
    const perAllyMatch = clean.match(
      new RegExp(`this card costs (\\d+) less to ${targetVerb} for each (\\w+) ally you control`, 'i')
    );
    if (perAllyMatch) {
      const per = parseInt(perAllyMatch[1], 10);
      const sub = perAllyMatch[2].toUpperCase();
      const count = player.field.filter((u) => u.types.includes('ALLY') && u.subtypes.includes(sub)).length;
      cost -= per * count;
      continue;
    }

    // 4. "As long as you control a(n) <subtype> <type>, this card costs X less to activate/materialize"
    const condCtrlMatch = clean.match(
      new RegExp(`As long as you control (?:a|an) (\\w+) (ally|object|item|weapon),? this card costs (\\d+) less to ${targetVerb}`, 'i')
    );
    if (condCtrlMatch) {
      const sub = condCtrlMatch[1].toUpperCase();
      const kind = condCtrlMatch[2].toUpperCase();
      const hasIt = player.field.some(
        (u) =>
          (kind === 'OBJECT' || u.types.includes(kind)) &&
          (u.subtypes.includes(sub) || u.elements.includes(sub))
      );
      if (hasIt) cost -= parseInt(condCtrlMatch[3], 10);
      continue;
    }

    // 5. "As long as you control two or more Fatestone..."
    const twoOrMoreMatch = clean.match(
      new RegExp(`As long as you control two or more Fatestone[^,]*,? this card costs (\\d+) less to ${targetVerb}`, 'i')
    );
    if (twoOrMoreMatch) {
      const cnt = player.field.filter(
        (u) => u.subtypes.includes('FATESTONE') || u.subtypes.includes('FATEBOUND')
      ).length;
      if (cnt >= 2) cost -= parseInt(twoOrMoreMatch[1], 10);
      continue;
    }

    // 6. Simple "This card costs X less to activate/materialize"
    const simpleMatch = clean.match(new RegExp(`this card costs (\\d+) less to ${targetVerb}\\b`, 'i'));
    if (simpleMatch && !/for each|if it targets|as long as/i.test(clean)) {
      cost -= parseInt(simpleMatch[1], 10);
    }
  }

  // Passive field aura: "Champion cards you materialize cost X less to materialize"
  if (mode === 'MATERIALIZE' && card.types.includes('CHAMPION')) {
    for (const f of player.field) {
      const m = stripMarkdown(f.effect ?? '').match(/Champion cards you materialize cost (\d+) less/i);
      if (m) cost -= parseInt(m[1], 10);
    }
  }

  return Math.max(0, cost);
}

export interface ParsedActivatedAbility {
  costType: 'REST' | 'BANISH' | 'SACRIFICE' | 'NONE';
  reserveCost: number;
  requiresRest: boolean;
  requiresBanish: boolean;
  requiredCounter?: { type: string; count: number };
  label: string;
  labelZh: string;
  effectClause: string;
}

export function getActivatedAbility(card: CardInstance, player?: PlayerState): ParsedActivatedAbility | null {
  const text = stripMarkdown(card.effect ?? '');
  if (!text) return null;
  const escaped = card.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const norm = text.replace(new RegExp(escaped, 'g'), 'CARDNAME');

  // Match Diao Chan, Enchantress Inherited Effect (also inherited by higher-level Diao Chan champions)
  const hasDiaoChanInherited =
    card.slug === 'diao-chan-enchantress' ||
    card.lineage?.includes('Diao Chan, Enchantress') ||
    /Inherited Effect\s*[—-]\s*\[REST\]:\s*Activate a Reaction Spell card from your memory/i.test(norm);
  if (hasDiaoChanInherited && card.types.includes('CHAMPION')) {
    return {
      costType: 'REST',
      reserveCost: 0,
      requiresRest: true,
      requiresBanish: false,
      label: 'Activate a Reaction Spell card from your memory (opponent turn only)',
      labelZh: '從記憶區施放一張 Reaction 法術（移除 glimmer 指示物）',
      effectClause: 'DIAO_CHAN_MEMORY_SPELL',
    };
  }

  // Match lines like: "(6), [REST]: Transform..." or "(3), Banish CARDNAME: ..." or "[REST]: ..." or "Rest CARDNAME: ..." or "Banish CARDNAME: ..."
  const lines = norm.split(/\n+/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || /^(?:On Enter|On Attack|On Death|On Hit|On Leave)\b/i.test(line)) continue;

    const colonIdx = line.indexOf(':');
    if (colonIdx <= 0) continue;

    const costPart = line.slice(0, colonIdx);
    const effectClause = line.slice(colonIdx + 1).trim();
    if (!effectClause) continue;

    const hasRest = /\[REST\]|\bRest CARDNAME\b/i.test(costPart);
    const hasBanish = /\bBanish CARDNAME\b/i.test(costPart);
    const numCostMatch = costPart.match(/\((\d+)\)/);
    if (!hasRest && !hasBanish && !numCostMatch) continue;

    let reserveCost = numCostMatch ? parseInt(numCostMatch[1], 10) : 0;

    // Apply "This ability costs (X) less to activate the first time you activate it."
    const firstTimeMatch = effectClause.match(
      /This ability costs \((\d+)\) less to activate the first time you activate it/i
    );
    if (firstTimeMatch && (card.abilityActivationCount ?? 0) === 0) {
      reserveCost = Math.max(0, reserveCost - parseInt(firstTimeMatch[1], 10));
    }

    // Apply "This ability costs (X) less to activate for each card you've materialized this turn."
    if (player) {
      const perMatMatch = effectClause.match(
        /This ability costs \((\d+)\) less to activate for each card you['’]ve materialized this turn/i
      );
      if (perMatMatch) {
        const perMat = parseInt(perMatMatch[1], 10);
        const isGuoJiaBonus = /\[Guo Jia Bonus\]/i.test(costPart);
        const champ = player.field.find((c) => c.instanceId === player.championInstanceId);
        if (!isGuoJiaBonus || (champ && /Guo Jia/i.test(champ.name))) {
          reserveCost = Math.max(0, reserveCost - perMat * (player.materializeCountThisTurn ?? 0));
        }
      }
    }

    // Check "remove X <type> counters from your champion" requirement inside effectClause
    let requiredCounter: { type: string; count: number } | undefined;
    const remCounterMatch = effectClause.match(
      /remove (a|an|one|two|three|four|five|six|seven|eight|nine|ten|\d+) (\w+) counters? from your champion/i
    );
    if (remCounterMatch) {
      requiredCounter = {
        count: parseNum(remCounterMatch[1]),
        type: remCounterMatch[2].toLowerCase(),
      };
    }

    const costType = hasBanish ? 'BANISH' : hasRest ? 'REST' : 'NONE';
    return {
      costType,
      reserveCost,
      requiresRest: hasRest,
      requiresBanish: hasBanish,
      requiredCounter,
      label: effectClause,
      labelZh: hasBanish ? '放逐發動效果' : hasRest ? '橫置發動效果' : '發動效果',
      effectClause,
    };
  }

  return null;
}

const CUSTOM_EFFECTS: Record<string, EffectHandler> = {
  'spirit-of-fire': ({ controllerId, addLog }) => {
    addLog('Spirit of Fire entered the field.', '火焰之靈進入戰場。', controllerId);
  },
  'spirit-of-wind': ({ controllerId, addLog }) => {
    addLog('Spirit of Wind entered the field.', '風之靈進入戰場。', controllerId);
  },
  'guo-jia-chosen-disciple': ({ state, controllerId, addLog }) => {
    const player = state.players[controllerId];
    if (!player) return;
    const controlsFatestone = player.field.some(
      (c) => c.types.includes('REGALIA') && c.subtypes.includes('FATESTONE')
    );
    if (controlsFatestone) {
      addLog(
        'Guo Jia, Chosen Disciple entered (already control a Fatestone regalia).',
        'Guo Jia, Chosen Disciple 進場（場上已有 Fatestone 王權，未額外放置）。',
        controllerId
      );
      return;
    }
    const fatestones = player.materialDeck
      .filter((c) => c.types.includes('REGALIA') && c.subtypes.includes('FATESTONE'))
      .sort((a, b) => (a.costMemory ?? 0) - (b.costMemory ?? 0));
    if (fatestones.length === 0) {
      addLog(
        'Guo Jia, Chosen Disciple entered (no Fatestone regalia in Material Deck).',
        'Guo Jia, Chosen Disciple 進場（物質牌組內無 Fatestone 王權）。',
        controllerId
      );
      return;
    }
    const chosen = fatestones[0];
    const idx = player.materialDeck.findIndex((c) => c.instanceId === chosen.instanceId);
    if (idx >= 0) {
      player.materialDeck.splice(idx, 1);
      chosen.zone = 'field';
      player.field.push(chosen);
      addLog(
        `Guo Jia, Chosen Disciple put ${chosen.name} (lowest memory cost) onto the field!`,
        `Guo Jia, Chosen Disciple【進場時】從物質牌組將記憶費用最低的 ${chosen.nameZh} 放到場上！`,
        controllerId
      );
    }
  },
  'guo-jia-blessed-scion': ({ controllerId, openChoice }) => {
    openChoice(
      controllerId,
      'guo-jia-blessed-scion',
      'Guo Jia, Blessed Scion',
      '【進場時】選擇：要在 Guo Jia, Blessed Scion 身上放置 2 個 quest 指示物，還是抽 1 張牌？',
      [
        { id: 'quest', label: '放置 2 個 quest 指示物' },
        { id: 'draw', label: '不放指示物，抽 1 張牌' },
      ]
    );
  },
  'guo-jia-heavens-favored': ({ controllerId, openChoice }) => {
    openChoice(
      controllerId,
      'guo-jia-heavens-favored',
      "Guo Jia, Heaven's Favored",
      "【進場時】選擇：要在 Guo Jia, Heaven's Favored 身上放置 3 個 quest 指示物，還是回復 3 點生命？",
      [
        { id: 'quest', label: '放置 3 個 quest 指示物' },
        { id: 'recover', label: '不放指示物，回復 3 點生命' },
      ]
    );
  },
  'portentous-tanggu': ({ state, controllerId, addLog }) => {
    const champ = state.players[controllerId]?.field.find(
      (c) => c.instanceId === state.players[controllerId]?.championInstanceId
    );
    if (champ && /Guo Jia/i.test(champ.name)) {
      champ.counters['quest'] = (champ.counters['quest'] ?? 0) + 1;
      addLog(
        'Portentous Tanggu: put 1 quest counter on your champion.',
        'Portentous Tanggu【進場時】在你的郭嘉英雄上放置了 1 個 quest 指示物。',
        controllerId
      );
    }
  },
  'lorraine-wandering-warrior': ({ controllerId, drawCards, addLog }) => {
    drawCards(controllerId, 1);
    addLog('Lorraine, Wandering Warrior materialized and drew 1 card.', '流浪戰士洛琳物質化並抽了 1 張牌。', controllerId);
  },
  'rai-spellcrafter': ({ controllerId, drawCards, addLog }) => {
    drawCards(controllerId, 1);
    addLog('Rai, Spellcrafter materialized and drew 1 card.', '咒術師萊伊物質化並抽了 1 張牌。', controllerId);
  },
  'beseech-the-winds': ({ controllerId, grantMaterialize, addLog }) => {
    grantMaterialize(controllerId, 1);
    addLog(
      'Beseech the Winds: Materialize a card from your Material Deck.',
      'Beseech the Winds 結算：可立即從物質牌組物質化 1 張牌！',
      controllerId
    );
  },
  'beseeched-fatestone': ({ controllerId, grantMaterialize, addLog }) => {
    grantMaterialize(controllerId, 1);
    addLog(
      'Beseeched Fatestone: Materialize a card from your Material Deck.',
      'Beseeched Fatestone 進場：可立即從物質牌組物質化 1 張牌！',
      controllerId
    );
  },
  'angelic-channeling': ({ state, controllerId, openCardSelect, addLog }) => {
    const player = state.players[controllerId];
    if (!player) return;
    const isAdv = (c: CardInstance) => c.elements.some((e) => ADVANCED_ELEMENTS.has(e.toUpperCase()));
    const candidates = [
      ...player.memory.filter(isAdv),
      ...player.hand.filter(isAdv),
    ];
    if (candidates.length === 0) {
      addLog(
        'Angelic Channeling resolved (no advanced element cards in hand/memory to banish).',
        'Angelic Channeling 結算（手牌與記憶區目前無進階屬性牌可放逐）。',
        controllerId
      );
      return;
    }
    openCardSelect(
      controllerId,
      'angelic-channeling',
      'Angelic Channeling',
      candidates,
      0,
      Math.min(3, candidates.length)
    );
  },
  'dungeon-guide': ({ state, controllerId, openChoice, addLog }) => {
    const player = state.players[controllerId];
    if (!player) return;
    if (player.memory.length >= 2) {
      openChoice(
        controllerId,
        'dungeon-guide',
        'Dungeon Guide',
        '【進場時】是否從記憶區隨機放逐 2 張牌以升級你的勇者？',
        [
          { id: 'yes', label: '是，從記憶區隨機放逐 2 張牌並升級勇者' },
          { id: 'no', label: '否，不放逐也不升級' },
        ]
      );
    } else {
      addLog(
        'Dungeon Guide entered (fewer than 2 cards in Memory to banish for level up).',
        'Dungeon Guide 進場（記憶區不足 2 張牌，未觸發升級）。',
        controllerId
      );
    }
  },
  'coiled-fatestone': ({ state, source, controllerId, dealDamage, transformCard, addLog }) => {
    // Activated ability handler for Coiled Fatestone
    for (const pid of state.playerOrder) {
      const cid = state.players[pid]?.championInstanceId;
      if (cid) dealDamage(cid, 1, 'Coiled Fatestone');
    }
    if (source) {
      source.counters['age'] = (source.counters['age'] ?? 0) + 1;
      addLog(
        `Coiled Fatestone put 1 age counter on itself (${source.counters['age']}).`,
        `Coiled Fatestone 放置了 1 個 age 指示物（目前 ${source.counters['age']} 個）。`,
        controllerId
      );
      if (source.counters['age'] >= 3) {
        source.counters['age'] = 0;
        transformCard(source.instanceId);
      }
    }
  },
  'idle-fatestone': ({ state, source, controllerId, transformCard, addLog }) => {
    const player = state.players[controllerId];
    if (!player || player.mainDeck.length === 0) return;
    const top = player.mainDeck[0];
    const cost = top.costReserve ?? 0;
    if (cost % 2 === 0) {
      if (source) {
        source.counters['buff'] = (source.counters['buff'] ?? 0) + 1;
      }
      addLog(
        `Idle Fatestone revealed ${top.name} (even cost ${cost}) -> put 1 buff counter on Idle Fatestone.`,
        `Idle Fatestone 展示了 ${top.nameZh}（儲備費用 ${cost} 為偶數）→ 放置 1 個 buff 指示物。`,
        controllerId
      );
    } else {
      addLog(
        `Idle Fatestone revealed ${top.name} (odd cost ${cost}) -> transforming!`,
        `Idle Fatestone 展示了 ${top.nameZh}（儲備費用 ${cost} 為奇數）→ 觸發轉化！`,
        controllerId
      );
      if (source) transformCard(source.instanceId);
    }
  },
  'rictus-tiding': ({ state, controllerId, addLog, openDeckView }) => {
    const player = state.players[controllerId];
    if (!player || player.mainDeck.length === 0) return;
    const top2 = player.mainDeck.slice(0, 2);
    if (top2.length === 1) {
      const c1 = player.mainDeck.shift()!;
      c1.zone = 'memory';
      player.memory.push(c1);
      addLog('Rictus Tiding put top card into Memory.', 'Rictus Tiding 將牌庫頂 1 張牌放入記憶區。', controllerId);
      return;
    }
    const totalCost = (top2[0].costReserve ?? 0) + (top2[1].costReserve ?? 0);
    if (totalCost === 8) {
      const c1 = player.mainDeck.shift()!;
      const c2 = player.mainDeck.shift()!;
      c1.zone = 'memory';
      c2.zone = 'memory';
      player.memory.push(c1, c2);
      addLog(
        `Rictus Tiding revealed ${c1.name} + ${c2.name} (total cost 8) -> both put into Memory!`,
        `Rictus Tiding 展示牌庫頂兩張牌（${c1.nameZh}、${c2.nameZh}）總費用剛好為 8，兩張皆放入記憶區！`,
        controllerId
      );
    } else {
      openDeckView(controllerId, 2, 'CHOOSE_ONE_MEMORY', 'Rictus Tiding', 0);
    }
  },
  'dream-fairy': ({ state, source, controllerId, stackItem, destroyOrBanish, addLog }) => {
    const tid = stackItem.targetIds[0];
    if (!tid) {
      addLog('Dream Fairy entered (no opposing ally targeted).', 'Dream Fairy 進場（未指定對手盟友目標）。', controllerId);
      return;
    }
    const target = state.playerOrder
      .filter((pid) => pid !== controllerId)
      .flatMap((pid) => state.players[pid].field)
      .find((c) => c.instanceId === tid && c.types.includes('ALLY'));
    if (!target) {
      addLog('Dream Fairy: target ally no longer on opposing field.', 'Dream Fairy：目標盟友已不在對手場上。', controllerId);
      return;
    }
    const lockedName = target.name;
    const lockedNameZh = target.nameZh || target.name;
    destroyOrBanish(target.instanceId, 'memory');
    if (source) {
      source.lockedCardName = lockedName;
    }
    addLog(
      `Dream Fairy returned ${lockedName} to owner's memory; opponents can't activate cards named ${lockedName}.`,
      `Dream Fairy【進場時】將 ${lockedNameZh} 返回記憶區！只要你控制 Dream Fairy，對手就不能使用「${lockedNameZh}」！`,
      controllerId
    );
  },
  'displace': ({ state, controllerId, stackItem, addLog }) => {
    const tid = stackItem.targetIds[0];
    if (tid) {
      for (const pid of state.playerOrder) {
        const u = state.players[pid].field.find((c) => c.instanceId === tid);
        if (u && u.types.includes('ALLY')) {
          u.rested = true;
          u.damage = 0;
          u.powerMod = 0;
          addLog(`Displace flickered ${u.name} (returned rested).`, `Displace 放逐並將 ${u.nameZh} 橫置放回場上。`, controllerId);
        }
      }
    }
    const player = state.players[controllerId];
    if (player && matchesClassBonus(player, { classes: ['MAGE', 'CLERIC'] })) {
      const champ = player.field.find((c) => c.instanceId === player.championInstanceId);
      if (champ) {
        champ.counters['enlighten'] = (champ.counters['enlighten'] ?? 0) + 1;
        addLog(
          `Displace [Class Bonus]: put 1 enlighten counter on ${champ.name}.`,
          `Displace【職業加成】：在 ${champ.nameZh} 身上放置了 1 個 enlighten 指示物（目前 ${champ.counters['enlighten']} 個）！`,
          controllerId
        );
      }
    } else {
      addLog(
        `Displace [Class Bonus]: champion class does not match MAGE/CLERIC.`,
        `Displace【職業加成】：目前勇者職業不符合 CLERIC / MAGE，未放置 enlighten 指示物。`,
        controllerId
      );
    }
  },
  'byakkos-command': ({ state, controllerId, stackItem, buffUnit, restUnit, addLog }) => {
    const tid = stackItem.targetIds[0];
    if (!tid) {
      addLog(
        "Byakko's Command resolved without a valid Beast ally target.",
        "Byakko's Command 結算：未指定有效的 Beast 盟友目標。",
        controllerId
      );
      return;
    }
    const target = state.playerOrder
      .flatMap((pid) => state.players[pid].field)
      .find((c) => c.instanceId === tid);
    if (!target || !target.types.includes('ALLY') || !target.subtypes.includes('BEAST')) {
      addLog(
        "Byakko's Command: target is not a Beast ally.",
        "Byakko's Command 結算：目標不是 Beast 盟友。",
        controllerId
      );
      return;
    }
    target.counters['buff'] = (target.counters['buff'] ?? 0) + 1;
    buffUnit(target.instanceId, 1, 1);
    if (target.subtypes.includes('SHENJU')) {
      restUnit(target.instanceId, false);
      addLog(
        `Byakko's Command: put 1 buff counter on ${target.name} and woke it up (Shenju)!`,
        `Byakko's Command：在 ${target.nameZh} 身上放置 1 個 buff 指示物，並因 Shenju 喚醒了它！`,
        controllerId
      );
    } else {
      addLog(
        `Byakko's Command: put 1 buff counter on ${target.name}.`,
        `Byakko's Command：在 ${target.nameZh} 身上放置 1 個 buff 指示物！`,
        controllerId
      );
    }
  },
  'harness-lightning': ({ controllerId, stackItem, openChoice }) => {
    openChoice(
      controllerId,
      'harness-lightning',
      'Harness Lightning',
      '請選擇一項效果（結算後放逐 Harness Lightning）：',
      [
        { id: 'empower', label: '獲得 Empower 4，然後放逐 Harness Lightning' },
        { id: 'buff_ally', label: '目標盟友直到回合結束 +4 攻擊力，然後放逐 Harness Lightning' },
      ],
      {
        sourceInstanceId: stackItem.sourceInstanceId,
        targetIds: stackItem.targetIds,
      }
    );
  },
  'uther-illustrious-king': ({ state, controllerId, stackItem, destroyOrBanish, addLog }) => {
    const player = state.players[controllerId];
    const uther = player?.field.find((c) => c.slug === 'uther-illustrious-king');
    const tid = stackItem.targetIds[0];
    if (uther && tid) {
      const target = state.playerOrder.flatMap((pid) => state.players[pid].field).find((c) => c.instanceId === tid);
      if (target && !target.types.includes('CHAMPION') && target.instanceId !== uther.instanceId) {
        uther.rested = true;
        destroyOrBanish(tid, 'banishment');
        addLog('Uther rested and banished target non-champion object.', 'Uther 橫置並放逐目標非勇者物件。', controllerId);
      }
    }
  },
  'combat-training': ({ controllerId, state, buffUnit, drawCards, addLog }) => {
    const champId = state.players[controllerId]?.championInstanceId;
    if (champId) buffUnit(champId, 1, 0);
    drawCards(controllerId, 1);
    addLog('Combat Training: Your champion gains +1 power and you draw 1 card.', '戰鬥訓練：你的英雄獲得 +1 攻擊力並抽 1 張牌。', controllerId);
  },
  'raised-slash': ({ controllerId, state, buffUnit, addLog }) => {
    const champId = state.players[controllerId]?.championInstanceId;
    if (champId) {
      buffUnit(champId, 2, 0);
      addLog('Raised Slash grants +2 power to your champion.', '上撩斬賦予你的英雄 +2 攻擊力。', controllerId);
    }
  },
  'quicksilver-grail': ({ controllerId, drawCards, addLog }) => {
    drawCards(controllerId, 1);
    addLog('Quicksilver Grail: Draw 1 card.', '水銀聖杯：抽 1 張牌。', controllerId);
  },
  'refracting-missile': ({ state, controllerId, stackItem, dealDamage, addLog }) => {
    const player = state.players[controllerId];
    const oppId = state.playerOrder.find((id) => id !== controllerId);
    if (!player) return;
    const fractalCount = player.field.filter(
      (c) => /Fractal/i.test(c.name) || c.subtypes.includes('FRACTAL')
    ).length;
    const dmg = fractalCount + 1;
    const targetId = stackItem.targetIds[0] ?? (oppId ? state.players[oppId]?.championInstanceId : undefined);
    if (targetId) {
      dealDamage(targetId, dmg, 'Refracting Missile');
      addLog(
        `Refracting Missile dealt ${dmg} damage (${fractalCount} Fractals + 1).`,
        `Refracting Missile 造成了 ${dmg} 點傷害（場上 ${fractalCount} 張 Fractal + 1）！`,
        controllerId
      );
    }
  },
  'shimmering-refraction': ({ state, source, controllerId, stackItem, dealDamage, drawIntoMemory, addLog }) => {
    const player = state.players[controllerId];
    const oppId = state.playerOrder.find((id) => id !== controllerId);
    if (!player) return;
    const phantasiaCount = player.field.filter((c) => c.types.includes('PHANTASIA')).length;
    const targetId = stackItem.targetIds[0] ?? (oppId ? state.players[oppId]?.championInstanceId : undefined);
    if (targetId) {
      if (phantasiaCount > 0) {
        dealDamage(targetId, phantasiaCount, 'Shimmering Refraction');
      }
      addLog(
        `Shimmering Refraction dealt ${phantasiaCount} damage (${phantasiaCount} Phantasias).`,
        `Shimmering Refraction 造成了 ${phantasiaCount} 點傷害（場上 ${phantasiaCount} 張幻象）！`,
        controllerId
      );
    }
    const champ = player.field.find((c) => c.instanceId === player.championInstanceId);
    if ((source?.activatedFromMemory || stackItem.payload?.activatedFromMemory) && champ && /Diao Chan/i.test(champ.name)) {
      drawIntoMemory(controllerId, 1);
      addLog(
        'Shimmering Refraction [Diao Chan Bonus]: activated from memory -> drew 1 card into memory.',
        'Shimmering Refraction【貂蟬加成】：從記憶區施放，額外抽 1 張牌放入記憶區！',
        controllerId
      );
    }
  },
  'frostsworn-paladin': ({ state, source, controllerId, openCardSelect, addLog }) => {
    const player = state.players[controllerId];
    if (!player) return;
    const fmCards = player.graveyard.filter((c) => hasKeyword(c, 'Floating Memory'));
    if (fmCards.length === 0) {
      addLog(
        'Frostsworn Paladin entered (no Floating Memory card in graveyard).',
        'Frostsworn Paladin 進場（墓地無 Floating Memory 牌可放逐）。',
        controllerId
      );
      return;
    }
    openCardSelect(
      controllerId,
      'frostsworn-paladin',
      'Frostsworn Paladin',
      fmCards,
      0,
      1,
      { sourceInstanceId: source?.instanceId }
    );
  },
  'fractal-of-insight': ({ source, controllerId, openChoice }) => {
    openChoice(
      controllerId,
      'fractal-of-insight',
      'Fractal of Insight',
      '【進場時】是否橫置 Fractal of Insight 以窺視（Glimpse 2）？',
      [
        { id: 'yes', label: '是，橫置並 Glimpse 2' },
        { id: 'no', label: '否，不橫置' },
      ],
      { sourceInstanceId: source?.instanceId }
    );
  },
  'fractal-of-refreshment': ({ state, controllerId, openCardSelect, addLog }) => {
    const player = state.players[controllerId];
    if (!player) return;
    const waterCards = player.memory.filter((c) =>
      c.elements.some((e) => e.toUpperCase() === 'WATER')
    );
    if (waterCards.length === 0) {
      addLog(
        'Fractal of Refreshment entered (no Water cards in memory).',
        'Fractal of Refreshment 進場（記憶區無水屬性牌）。',
        controllerId
      );
      return;
    }
    openCardSelect(
      controllerId,
      'fractal-of-refreshment',
      'Fractal of Refreshment',
      waterCards,
      0,
      Math.min(3, waterCards.length)
    );
  },
  'diao-chan-enchantress': ({ source, controllerId, addLog }) => {
    if (source) {
      source.counters['glimmer'] = (source.counters['glimmer'] ?? 0) + 2;
      addLog(
        'Diao Chan, Enchantress: put 2 glimmer counters on herself.',
        'Diao Chan, Enchantress【進場時】：放置了 2 個 glimmer 指示物！',
        controllerId
      );
    }
  },
  'acquiescing-rejection': ({ state, controllerId, openChoice, addLog }) => {
    const targetItem = [...state.stack].reverse().find((it) => it.controllerId !== controllerId && it.kind === 'CARD');
    if (!targetItem) {
      addLog(
        'Acquiescing Rejection resolved (no opposing card activation on stack).',
        'Acquiescing Rejection 結算（堆疊上無對手的卡牌使用可反擊）。',
        controllerId
      );
      return;
    }
    openChoice(
      targetItem.controllerId,
      'acquiescing-rejection-opp',
      'Acquiescing Rejection（對手使用反擊）',
      `對手使用了 Acquiescing Rejection 試圖反擊你的「${targetItem.nameZh || targetItem.name}」！\n是否讓對手抽 2 張牌以保住你的牌？`,
      [
        { id: 'let_draw', label: '讓對手抽 2 張牌（我的牌不被反擊）' },
        { id: 'negate', label: '不讓對手抽牌（我的牌被反擊並放逐）' },
      ],
      { targetStackId: targetItem.id, casterId: controllerId }
    );
  },
  'frostbind': ({ state, controllerId, openChoice, addLog }) => {
    const targetItem = [...state.stack].reverse().find((it) => it.controllerId !== controllerId && it.kind === 'CARD');
    if (!targetItem) {
      addLog(
        'Frostbind resolved (no opposing card activation on stack).',
        'Frostbind 結算（堆疊上無對手的卡牌使用可反擊）。',
        controllerId
      );
      return;
    }
    const targetPlayer = state.players[targetItem.controllerId];
    const canPay = (targetPlayer?.hand.length ?? 0) >= 2;
    openChoice(
      targetItem.controllerId,
      'frostbind-opp',
      'Frostbind（對手使用反擊）',
      `對手使用了 Frostbind 試圖反擊你的「${targetItem.nameZh || targetItem.name}」！\n是否從手牌放 2 張牌進記憶區支付 (2) 以保住你的牌？`,
      [
        ...(canPay ? [{ id: 'pay_2', label: '支付 (2)（從手牌隨機放 2 張進記憶區，不被反擊）' }] : []),
        { id: 'negate', label: '不支付 (2)（我的牌被反擊並放逐）' },
      ],
      { targetStackId: targetItem.id, casterId: controllerId }
    );
  },
};

export function isCardScripted(slug: string, effectText: string): boolean {
  if (CUSTOM_EFFECTS[slug]) return true;
  const text = stripMarkdown(effectText || '').trim();
  if (!text) return true;
  const patterns = [
    /draw (?:a|an|one|two|three|four|five|six|seven|eight|nine|ten|\d+) cards?/i,
    /materialize a card/i,
    /deal (?:\d+|X) damage/i,
    /prevent (?:the next )?\d+/i,
    /gains? \+\d+ power/i,
    /gets? [+-]\d+ power/i,
    /gains? \+\d+ life/i,
    /recover \d+/i,
    /(?:rest|wake|destroy|banish|return|suppress) target/i,
    /put (?:a|an|one|two|three|four|five|six|seven|eight|nine|ten|\d+) \w+ counters?/i,
    /costs? \d+ less/i,
    /summon (?:a|an|one|two|three|four|\d+)/i,
    /\b(floating memory|taunt|intercept|stealth|true sight|spellshroud|class bonus|glimpse|scavenge|negate|empower|transform|distant|vigor|steadfast|hindered|immortality|omnishroud)\b/i,
  ];
  return patterns.some((p) => p.test(text));
}

export function resolveEffectClause(rawClause: string, ctx: EffectContext, skipYouMay = false): boolean {
  const clause = stripMarkdown(rawClause);
  let resolvedAny = false;
  const { state, controllerId, stackItem } = ctx;
  const opponentId = state.playerOrder.find((id) => id !== controllerId);

  // 0. Optional "You may ..." choice prompt
  const strippedYouMay = clause
    .trim()
    .replace(/^(?:\[[^\]]+\]\s*)*(?:On Enter|On Attack|On Death|On Leave|On Foster)\s*:\s*/i, '')
    .trim();
  if (!skipYouMay && /^You may /i.test(strippedYouMay)) {
    const cleanText = strippedYouMay;
    const promptZh = ctx.source?.effectZh
      ? `【可選效果】是否執行 ${stackItem.nameZh || stackItem.name} 的效果？\n${cleanText}`
      : `【可選效果】是否執行：${cleanText}？`;
    ctx.openChoice(
      controllerId,
      'you-may-clause',
      stackItem.nameZh || stackItem.name,
      promptZh,
      [
        { id: 'yes', label: '是，執行此效果' },
        { id: 'no', label: '否，不執行' },
      ],
      {
        clause: cleanText,
        sourceInstanceId: ctx.source?.instanceId,
        targetIds: stackItem.targetIds,
      }
    );
    return true;
  }

  // 1. Draw into memory: "Draw a card into your memory" / "Draw two cards into your memory"
  const isDeckViewWithDraw =
    /(?:glimpse|look at the top) (a|an|one|two|three|four|five|six|\d+)[^.]*\.\s*(?:then\s+)?draw (a|an|one|two|three|four|five|six|\d+) cards?/i.test(
      clause
    );

  const drawMemMatch = clause.match(/draw (a|an|one|two|three|four|five|six|\d+) cards? into your memory/i);
  if (drawMemMatch) {
    const count = parseNum(drawMemMatch[1]);
    if (count > 0) {
      ctx.drawIntoMemory(controllerId, count);
      ctx.addLog(
        `${stackItem.name}: drew ${count} card(s) into Memory.`,
        `${stackItem.nameZh}：抽了 ${count} 張牌放入記憶區。`,
        controllerId
      );
      resolvedAny = true;
    }
  } else if (!isDeckViewWithDraw) {
    // 2. Normal Draw X cards / Draw a card / Draw two cards (deferred if after Look at top X)
    const drawMatch = clause.match(/draw (a|an|one|two|three|four|five|six|\d+) cards?/i);
    if (drawMatch) {
      const count = parseNum(drawMatch[1]);
      if (count > 0) {
        ctx.drawCards(controllerId, count);
        ctx.addLog(
          `${stackItem.name}: drew ${count} card(s).`,
          `${stackItem.nameZh}：抽了 ${count} 張牌。`,
          controllerId
        );
        resolvedAny = true;
      }
    }
  }

  // 3. Materialize a card from your material deck
  if (/materialize a card from your material deck/i.test(clause)) {
    ctx.grantMaterialize(controllerId, 1);
    resolvedAny = true;
  }

  // 4. Prevent X damage
  const preventMatch = clause.match(/prevent (?:the next )?(\d+) (?:of that )?damage/i);
  if (preventMatch) {
    const amt = parseInt(preventMatch[1], 10);
    const targetId = stackItem.targetIds[0] ?? state.players[controllerId]?.championInstanceId;
    if (targetId && amt > 0) {
      ctx.addPreventDamage(targetId, amt);
      resolvedAny = true;
    }
  }

  // 5. Deal X damage
  const aoeMatch = clause.match(/deal (\d+) damage to each opposing unit/i);
  if (aoeMatch && opponentId) {
    const dmg = parseInt(aoeMatch[1], 10);
    const targets = state.players[opponentId].field
      .filter((u) => u.types.includes('CHAMPION') || u.types.includes('ALLY'))
      .map((u) => u.instanceId);
    for (const tid of targets) {
      ctx.dealDamage(tid, dmg, stackItem.name);
    }
    resolvedAny = true;
  } else {
    const dmgMatch = clause.match(/deal (\d+) (?:unpreventable )?damage/i);
    if (dmgMatch) {
      const dmg = parseInt(dmgMatch[1], 10);
      const targetId =
        stackItem.targetIds[0] ?? (opponentId ? state.players[opponentId]?.championInstanceId : null);
      if (targetId && dmg > 0) {
        ctx.dealDamage(targetId, dmg, stackItem.name);
        resolvedAny = true;
      }
    }
  }

  // 6. Buff / Debuff power & life
  const bothMatch = clause.match(/(?:gains?|gets?) \+(\d+) power and \+(\d+) life/i);
  if (bothMatch) {
    const p = parseInt(bothMatch[1], 10);
    const l = parseInt(bothMatch[2], 10);
    const targetId = stackItem.targetIds[0] ?? state.players[controllerId]?.championInstanceId;
    if (targetId) {
      ctx.buffUnit(targetId, p, l);
      resolvedAny = true;
    }
  } else {
    const powerMatch = clause.match(/(?:gains?|gets?) \+(\d+) power/i);
    if (powerMatch) {
      const amt = parseInt(powerMatch[1], 10);
      const targetId = stackItem.targetIds[0] ?? state.players[controllerId]?.championInstanceId;
      if (targetId && amt > 0) {
        ctx.buffUnit(targetId, amt, 0);
        resolvedAny = true;
      }
    }
    const debuffMatch = clause.match(/(?:gains?|gets?) -(\d+) power/i);
    if (debuffMatch) {
      const amt = parseInt(debuffMatch[1], 10);
      const targetId =
        stackItem.targetIds[0] ?? (opponentId ? state.players[opponentId]?.championInstanceId : null);
      if (targetId && amt > 0) {
        ctx.buffUnit(targetId, -amt, 0);
        resolvedAny = true;
      }
    }
  }

  // 7. Put X <type> counter(s) on ...
  const counterMatch = clause.match(/put (a|an|one|two|three|four|five|\d+) (\w+) counters? on/i);
  if (counterMatch) {
    const cnt = parseNum(counterMatch[1]);
    const cType = counterMatch[2].toLowerCase();
    const needsAllyTarget = /target\s+(?:\w+\s+)?ally\b/i.test(clause) && !/champion or ally/i.test(clause);
    const targetId = needsAllyTarget
      ? stackItem.targetIds[0]
      : (stackItem.targetIds[0] ?? state.players[controllerId]?.championInstanceId);
    if (targetId) {
      const targetUnit = state.playerOrder
        .flatMap((pid) => state.players[pid].field)
        .find((u) => u.instanceId === targetId);
      if (targetUnit && (!needsAllyTarget || targetUnit.types.includes('ALLY'))) {
        targetUnit.counters[cType] = (targetUnit.counters[cType] ?? 0) + cnt;
        if (cType === 'buff') {
          ctx.buffUnit(targetId, cnt, cnt);
        } else {
          ctx.addLog(
            `${stackItem.name}: put ${cnt} ${cType} counter(s) on ${targetUnit.name}.`,
            `${stackItem.nameZh}：在 ${targetUnit.nameZh} 身上放置了 ${cnt} 個 ${cType} 指示物。`,
            controllerId
          );
        }
        resolvedAny = true;
      }
    }
  }

  // 7b. AOE ally buffs: "Each other ally you control gets +X power" / "Allies you control get +X power"
  const aoeAllyBuff = clause.match(/(?:each other ally|allies) you control gets? \+(\d+) power/i);
  if (aoeAllyBuff) {
    const amt = parseInt(aoeAllyBuff[1], 10);
    const allies = state.players[controllerId]?.field.filter((u) => u.types.includes('ALLY')) ?? [];
    for (const a of allies) {
      ctx.buffUnit(a.instanceId, amt, 0);
    }
    resolvedAny = true;
  }

  // 7c. Summon token (e.g. "Summon a Powercell token rested", "Summon two Powercell tokens")
  const summonMatch = clause.match(/summon (a|an|one|two|three|four|\d+) ([^.]+?) tokens?( rested)?/i);
  if (summonMatch) {
    const count = parseNum(summonMatch[1]);
    const tokenName = summonMatch[2].trim();
    const rested = Boolean(summonMatch[3]);
    const tokenSlug = tokenName.toLowerCase().replace(/[^a-z0-9]+/g, '-');
    const tokenData = getTokenCardData(tokenSlug);
    const player = state.players[controllerId];
    if (player) {
      for (let i = 0; i < count; i++) {
        player.field.push({
          instanceId: `token-${Date.now()}-${Math.random().toString(36).slice(2, 6)}-${i}`,
          slug: tokenData?.slug ?? tokenSlug,
          name: tokenData?.name ?? `${tokenName} Token`,
          nameZh: tokenData?.translation?.nameZh ?? `${tokenName} 衍生物`,
          types: tokenData?.types?.length ? [...tokenData.types] : ['TOKEN', 'ALLY'],
          subtypes: tokenData?.subtypes ? [...tokenData.subtypes] : [],
          classes: tokenData?.classes ? [...tokenData.classes] : [],
          elements: tokenData?.elements?.length ? [...tokenData.elements] : ['NORM'],
          costMemory: tokenData?.costMemory ?? 0,
          costReserve: tokenData?.costReserve ?? 0,
          power: tokenData ? tokenData.power : 1,
          life: tokenData ? tokenData.life : 1,
          level: tokenData?.level ?? null,
          durability: tokenData?.durability ?? null,
          speed: tokenData?.speed ?? false,
          effect: tokenData?.effect ?? null,
          effectZh: tokenData?.translation?.effectZh ?? '衍生物',
          imageUrl: tokenData?.imageUrl ?? '',
          ownerId: controllerId,
          controllerId,
          zone: 'field',
          rested,
          damage: 0,
          preventDamage: 0,
          powerMod: 0,
          lifeMod: 0,
          counters: {},
          lineage: [],
          scripted: true,
        });
      }
      ctx.addLog(
        `${stackItem.name}: summoned ${count} ${tokenData?.name ?? tokenName} token(s)${rested ? ' rested' : ''}.`,
        `${stackItem.nameZh}：召喚了 ${count} 個 ${tokenData?.translation?.nameZh ?? tokenName} 衍生物${rested ? '（橫置）' : ''}。`,
        controllerId
      );
      resolvedAny = true;
    }
  }

  // 7d. Glimpse X / Look at top X cards / Scavenge X
  const glimpseMatch = clause.match(/(glimpse|look at the top|scavenge) (a|an|one|two|three|four|five|six|seven|eight|nine|ten|\d+)/i);
  if (glimpseMatch) {
    const cnt = parseNum(glimpseMatch[2]);
    const kw = glimpseMatch[1].toLowerCase();
    const mode = kw === 'glimpse' || kw === 'scavenge' ? 'GLIMPSE' : 'TOP_ONLY';
    let drawAfter = 0;
    if (isDeckViewWithDraw) {
      const dm = clause.match(/(?:glimpse|look at the top) [^.]*\.\s*(?:then\s+)?draw (a|an|one|two|three|four|five|six|\d+) cards?/i);
      if (dm) drawAfter = parseNum(dm[1]);
    }
    ctx.openDeckView(controllerId, cnt, mode, stackItem.nameZh || stackItem.name, drawAfter);
    resolvedAny = true;
  }

  // 7e. Mill X cards
  const millMatch = clause.match(/put the top (a|an|one|two|three|four|five|six|\d+) cards? of your deck into your graveyard/i);
  if (millMatch) {
    const cnt = parseNum(millMatch[1]);
    const player = state.players[controllerId];
    if (player) {
      for (let i = 0; i < cnt; i++) {
        const c = player.mainDeck.shift();
        if (c) {
          c.zone = 'graveyard';
          player.graveyard.push(c);
        }
      }
      ctx.addLog(
        `${stackItem.name}: milled ${cnt} card(s) to Graveyard.`,
        `${stackItem.nameZh}：將牌庫頂 ${cnt} 張牌送入墓地。`,
        controllerId
      );
      resolvedAny = true;
    }
  }

  // 7f. Discard / Opponent discards / Opponent puts cards from hand into memory
  const selfDiscardMatch = clause.match(/(?:^|[^a-z])discard (a|an|one|two|three|\d+) cards?(?: at random)?/i);
  if (selfDiscardMatch && !/opponent discards/i.test(clause)) {
    const cnt = parseNum(selfDiscardMatch[1]);
    const player = state.players[controllerId];
    if (player) {
      let discarded = 0;
      for (let i = 0; i < cnt && player.hand.length > 0; i++) {
        const idx = /at random/i.test(clause) ? Math.floor(Math.random() * player.hand.length) : 0;
        const [disc] = player.hand.splice(idx, 1);
        disc.zone = 'graveyard';
        player.graveyard.push(disc);
        discarded++;
      }
      if (discarded > 0) {
        ctx.addLog(
          `${stackItem.name}: discarded ${discarded} card(s).`,
          `${stackItem.nameZh}：棄掉了 ${discarded} 張手牌。`,
          controllerId
        );
        resolvedAny = true;
      }
    }
  }
  if (/opponent discards a card/i.test(clause) && opponentId) {
    const opp = state.players[opponentId];
    if (opp && opp.hand.length > 0) {
      const randIdx = Math.floor(Math.random() * opp.hand.length);
      const [disc] = opp.hand.splice(randIdx, 1);
      disc.zone = 'graveyard';
      opp.graveyard.push(disc);
      ctx.addLog(
        `${opp.name} discarded ${disc.name}.`,
        `${opp.name} 棄掉了 ${disc.nameZh}。`,
        opponentId
      );
      resolvedAny = true;
    }
  }
  const oppToMemMatch = clause.match(/target opponent puts (a|an|one|two|three|\d+) cards? from their hand into their memory/i);
  if (oppToMemMatch && opponentId) {
    const cnt = parseNum(oppToMemMatch[1]);
    const opp = state.players[opponentId];
    if (opp) {
      for (let i = 0; i < cnt && opp.hand.length > 0; i++) {
        const c = opp.hand.shift()!;
        c.zone = 'memory';
        opp.memory.push(c);
      }
      ctx.addLog(
        `${opp.name} put ${cnt} card(s) from hand into Memory.`,
        `${opp.name} 將 ${cnt} 張手牌放入記憶區。`,
        opponentId
      );
      resolvedAny = true;
    }
  }

  // 7g. Transform, Empower, Negate, & Keyword / Status grants
  if (/\btransform\b/i.test(clause)) {
    const targetId = ctx.source?.instanceId ?? stackItem.targetIds[0];
    const wakeUp = /wake up and transform/i.test(clause);
    if (targetId && ctx.transformCard(targetId, wakeUp)) {
      resolvedAny = true;
    }
  }
  const empowerMatch = clause.match(/\bempower (\d+)\b/i);
  if (empowerMatch) {
    const amt = parseInt(empowerMatch[1], 10);
    const champ = state.players[controllerId]?.field.find(
      (c) => c.instanceId === state.players[controllerId]?.championInstanceId
    );
    if (champ && amt > 0) {
      champ.counters['empower'] = (champ.counters['empower'] ?? 0) + amt;
      ctx.addLog(
        `${stackItem.name}: Empower ${amt}.`,
        `${stackItem.nameZh}：獲得 Empower ${amt}。`,
        controllerId
      );
      resolvedAny = true;
    }
  }
  if (/\bnegate\b/i.test(clause) && state.stack.length > 0) {
    const countered = state.stack.pop();
    if (countered) {
      const owner = state.players[countered.controllerId];
      const card = countered.payload?.card as CardInstance | undefined;
      if (owner && card && countered.kind === 'CARD') {
        card.zone = 'graveyard';
        owner.graveyard.push(card);
      }
      ctx.addLog(
        `${stackItem.name}: negated ${countered.name}!`,
        `${stackItem.nameZh}：無效了堆疊上的 ${countered.nameZh}！`,
        controllerId
      );
      resolvedAny = true;
    }
  }
  if (/\bsuppress\b/i.test(clause) && stackItem.targetIds[0]) {
    const tid = stackItem.targetIds[0];
    const target = state.playerOrder.flatMap((pid) => state.players[pid].field).find((c) => c.instanceId === tid);
    if (target && !target.types.includes('CHAMPION')) {
      ctx.destroyOrBanish(tid, 'banishment');
      target.returnAtNextEndPhase = true;
      ctx.addLog(
        `${stackItem.name}: suppressed ${target.name} (returns at beginning of next End Phase).`,
        `${stackItem.nameZh}：壓制（Suppress）了 ${target.nameZh}，將於下個結束階段開始時返回場上。`,
        controllerId
      );
      resolvedAny = true;
    }
  }
  if (/\b(becomes distant|becomes fostered|gains? stealth|gains? spellshroud)\b/i.test(clause)) {
    const targetId = stackItem.targetIds[0] ?? state.players[controllerId]?.championInstanceId;
    ctx.addLog(
      `${stackItem.name}: applied status/keyword effect.`,
      `${stackItem.nameZh}：已套用狀態／關鍵字效果。`,
      controllerId
    );
    resolvedAny = true;
  }

  // 8. Gains +X life / Recover X
  const lifeMatch = clause.match(/(?:gains? \+(\d+) life|recover (\d+))/i);
  if (lifeMatch && !bothMatch) {
    const amt = parseInt(lifeMatch[1] || lifeMatch[2], 10);
    const targetId = stackItem.targetIds[0] ?? state.players[controllerId]?.championInstanceId;
    if (targetId && amt > 0) {
      ctx.healUnit(targetId, amt);
      resolvedAny = true;
    }
  }

  // 9. Rest / Wake / Destroy / Banish / Bounce target
  if (/rest target/i.test(clause) && stackItem.targetIds[0]) {
    ctx.restUnit(stackItem.targetIds[0], true);
    resolvedAny = true;
  }
  if (/wake (?:target|your champion)/i.test(clause)) {
    const tid = stackItem.targetIds[0] ?? state.players[controllerId]?.championInstanceId;
    if (tid) {
      ctx.restUnit(tid, false);
      resolvedAny = true;
    }
  }
  if (/destroy target/i.test(clause) && stackItem.targetIds[0]) {
    const isNonChamp = /non-champion/i.test(clause);
    const isAllyOnly = /target ally/i.test(clause) && !/champion or ally/i.test(clause);
    const tid = stackItem.targetIds[0];
    const target = state.playerOrder.flatMap((pid) => state.players[pid].field).find((c) => c.instanceId === tid);
    if (target && (!isNonChamp || !target.types.includes('CHAMPION')) && (!isAllyOnly || target.types.includes('ALLY'))) {
      ctx.destroyOrBanish(tid, 'graveyard');
      resolvedAny = true;
    }
  }
  if (/banish target/i.test(clause) && stackItem.targetIds[0]) {
    const isNonChamp = /non-champion/i.test(clause);
    const isAllyOnly = /target ally/i.test(clause) && !/champion or ally/i.test(clause);
    const tid = stackItem.targetIds[0];
    const target = state.playerOrder.flatMap((pid) => state.players[pid].field).find((c) => c.instanceId === tid);
    if (target && (!isNonChamp || !target.types.includes('CHAMPION')) && (!isAllyOnly || target.types.includes('ALLY'))) {
      ctx.destroyOrBanish(tid, 'banishment');
      resolvedAny = true;
    }
  }
  if (/return target .+ to its owner['’]s memory/i.test(clause) && stackItem.targetIds[0]) {
    const isAllyOnly = /target ally/i.test(clause) && !/champion or ally/i.test(clause);
    const tid = stackItem.targetIds[0];
    const target = state.playerOrder.flatMap((pid) => state.players[pid].field).find((c) => c.instanceId === tid);
    if (target && (!isAllyOnly || target.types.includes('ALLY'))) {
      ctx.destroyOrBanish(tid, 'memory');
      resolvedAny = true;
    }
  }
  if (/return target .+ to its owner['’]s hand/i.test(clause) && stackItem.targetIds[0]) {
    const isAllyOnly = /target ally/i.test(clause) && !/champion or ally/i.test(clause);
    const tid = stackItem.targetIds[0];
    const target = state.playerOrder.flatMap((pid) => state.players[pid].field).find((c) => c.instanceId === tid);
    if (target && (!isAllyOnly || target.types.includes('ALLY'))) {
      ctx.destroyOrBanish(tid, 'hand');
      resolvedAny = true;
    }
  }

  return resolvedAny;
}

export interface TargetRequirement {
  needsTarget: boolean;
  required: boolean;
  allyOnly: boolean;
  championOnly: boolean;
  nonChampionOnly: boolean;
  requiredSubtype?: string;
  controllerFilter?: 'SELF' | 'OPPONENT' | 'ANY';
  labelZh: string;
}

export function getTargetRequirement(
  effectText: string | null | undefined,
  mode: 'PLAY_CARD' | 'ACTIVATE_ABILITY' = 'PLAY_CARD'
): TargetRequirement {
  let text = stripMarkdown(effectText ?? '');
  if (mode === 'PLAY_CARD') {
    // Exclude activated ability lines like "(3): ..." or "[REST]: ..." when playing a permanent onto the field
    text = text
      .split(/\n+/)
      .filter((line) => {
        const l = line.trim();
        if (!l) return false;
        if (/^At the beginning of/i.test(l)) return false;
        if (/^(?:\[[^\]]+\]\s*)*Negate target card activation/i.test(l)) return false;
        const colonIdx = l.indexOf(':');
        if (colonIdx > 0 && !/^(?:\[[^\]]+\]\s*)*On Enter/i.test(l)) {
          const costPart = l.slice(0, colonIdx);
          if (/\[REST\]|\bRest\b|\bBanish\b|\(\d+\)|\(X\)/i.test(costPart)) return false;
        }
        return true;
      })
      .join('\n');
  }
  if (!/\btarget\b/i.test(text) || /\bnegate target\b/i.test(text)) {
    return {
      needsTarget: false,
      required: false,
      allyOnly: false,
      championOnly: false,
      nonChampionOnly: false,
      labelZh: '',
    };
  }
  const optional = /up to one target|you may/i.test(text);
  const subAllyMatch = text.match(/target\s+(?!opposing\b|attacking\b)(\w+)\s+ally\b/i);
  const requiredSubtype = subAllyMatch ? subAllyMatch[1].toUpperCase() : undefined;
  const allyItemWeapon = /target\s+ally,\s*item,\s*or\s*weapon/i.test(text);
  const allyOnly = !allyItemWeapon && /\btarget\s+(?:\w+\s+)?ally\b/i.test(text) && !/champion or ally/i.test(text);
  const championOnly = /\btarget\s+champion\b/i.test(text) && !/champion or ally/i.test(text);
  const nonChampionOnly = allyItemWeapon || /\btarget\s+non-champion\b/i.test(text);
  const controllerFilter = /\btarget\b(?:\s+\w+){0,4}\s+(?:unit|ally|allies|champion|object|item|weapon|phantasia|domain)s?\s+you don't control\b|\bopposing\b/i.test(text)
    ? 'OPPONENT'
    : /\btarget\b(?:\s+\w+){0,4}\s+(?:unit|ally|allies|champion|object|item|weapon|phantasia|domain)s?\s+you control\b/i.test(text)
      ? 'SELF'
      : 'ANY';

  let labelZh = '場上單位';
  if (requiredSubtype) labelZh = `${requiredSubtype} 盟友`;
  else if (allyOnly) labelZh = '盟友';
  else if (championOnly) labelZh = '勇者';
  else if (nonChampionOnly) labelZh = '非勇者物件';

  return {
    needsTarget: true,
    required: !optional,
    allyOnly,
    championOnly,
    nonChampionOnly,
    requiredSubtype,
    controllerFilter,
    labelZh,
  };
}

export function checkLineBonusConditions(
  player: PlayerState,
  card: Pick<CardInstance, 'classes' | 'elements' | 'effect'> | undefined,
  line: string
): { ok: boolean; strippedLine: string; skipReason?: string } {
  let rest = line.trim();
  const champ = player.field.find((c) => c.instanceId === player.championInstanceId);

  while (/^\[([^\]]+)\]/.test(rest)) {
    const m = rest.match(/^\[([^\]]+)\]\s*/)!;
    const tag = m[1].trim();
    rest = rest.slice(m[0].length);

    if (/^Class Bonus$/i.test(tag)) {
      if (!card || !matchesClassBonus(player, card)) {
        return { ok: false, strippedLine: rest, skipReason: '【職業加成】勇者職業不符' };
      }
    } else if (/^Element Bonus$/i.test(tag)) {
      if (!card || !hasEnabledElements(player, card).ok) {
        return { ok: false, strippedLine: rest, skipReason: '【元素加成】元素未啟用' };
      }
    } else if (/^Level (\d+)\+$/i.test(tag)) {
      const lv = parseInt(tag.match(/^Level (\d+)\+$/i)![1], 10);
      if ((champ?.level ?? 0) < lv) {
        return { ok: false, strippedLine: rest, skipReason: `【Lv.${lv}+】勇者等級不足` };
      }
    } else if (/^Memory (\d+)\+$/i.test(tag)) {
      const mem = parseInt(tag.match(/^Memory (\d+)\+$/i)![1], 10);
      if (player.memory.length < mem) {
        return { ok: false, strippedLine: rest, skipReason: `【Memory ${mem}+】記憶區張數不足` };
      }
    } else if (/^(.+) Bonus$/i.test(tag)) {
      const who = tag.match(/^(.+) Bonus$/i)![1].trim();
      if (!champ || !new RegExp(who.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i').test(champ.name)) {
        return { ok: false, strippedLine: rest, skipReason: `【${who} 加成】場上勇者非 ${who}` };
      }
    }
  }
  return { ok: true, strippedLine: rest };
}

export function resolveAutomaticEffect(ctx: EffectContext): boolean {
  const slug = ctx.stackItem.slug;

  if (ctx.stackItem.kind === 'ABILITY' && ctx.stackItem.payload?.effectClause) {
    if (slug === 'coiled-fatestone' || slug === 'idle-fatestone') {
      CUSTOM_EFFECTS[slug](ctx);
      return true;
    }
    const ok = resolveEffectClause(String(ctx.stackItem.payload.effectClause), ctx);
    if (!ok) {
      ctx.addLog(
        `${ctx.stackItem.name} ability resolved.`,
        `${ctx.stackItem.nameZh} 的主動能力已結算。`,
        ctx.controllerId
      );
    }
    return ok;
  }

  if (CUSTOM_EFFECTS[slug]) {
    CUSTOM_EFFECTS[slug](ctx);
    return true;
  }

  const rawText = ctx.source?.effect ?? '';
  if (!rawText.trim()) return true;

  // Strip activated abilities, phase triggers, and non-Enter triggers when resolving Enter/Play
  const escaped = (ctx.source?.name ?? '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const lines = stripMarkdown(rawText)
    .replace(new RegExp(escaped, 'g'), 'CARDNAME')
    .split(/\n+/)
    .filter((line) => {
      const l = line.trim();
      if (!l) return false;
      if (/^(?:On Attack|On Death|On Hit|On Leave)\s*:/i.test(l)) return false;
      if (/^At the beginning of/i.test(l)) return false;
      if (/^You may activate this card from your material deck/i.test(l)) return false;
      if (/^(?:\[[^\]]+\]\s*)*(?:This card costs|Champion cards you materialize cost)/i.test(l)) return false;
      if (/^(?:Fast Activation|Hindered|Vigor|Taunt|Intercept|Stealth|True Sight|Spellshroud|Omnishroud|Immortality|Steadfast|Bulwark|Renewable|Floating Memory|Efficiency|Pride \d+|Ranged \d+|Retort \d+|Cleave|Unblockable|Divine Relic|[\w\s']+ Lineage)(?:\s*\([^)]*\))?(?:,\s*(?:Fast Activation|Hindered|Vigor|Taunt|Intercept|Stealth|True Sight|Spellshroud|Omnishroud|Immortality|Steadfast|Bulwark|Renewable|Floating Memory|Efficiency|Pride \d+|Ranged \d+|Retort \d+|Cleave|Unblockable|Divine Relic)(?:\s*\([^)]*\))?)*\.?$/i.test(l)) {
        return false;
      }
      const colonIdx = l.indexOf(':');
      if (colonIdx > 0 && !/^On Enter/i.test(l)) {
        const costPart = l.slice(0, colonIdx);
        if (/\[REST\]|\bRest CARDNAME\b|\bBanish CARDNAME\b|\(\d+\)|\(X\)/i.test(costPart)) {
          return false;
        }
      }
      return true;
    });

  if (lines.length === 0) {
    ctx.addLog(
      `${ctx.stackItem.name} entered the field.`,
      `${ctx.stackItem.nameZh} 進入戰場。`,
      ctx.controllerId
    );
    return true;
  }

  const player = ctx.state.players[ctx.controllerId];
  let resolvedAny = false;
  for (const line of lines) {
    const bonusCheck = player
      ? checkLineBonusConditions(player, ctx.source, line)
      : { ok: true, strippedLine: line };
    if (!bonusCheck.ok) {
      ctx.addLog(
        `${ctx.stackItem.name}: skipped bonus (${bonusCheck.skipReason}).`,
        `${ctx.stackItem.nameZh}：${bonusCheck.skipReason}，未觸發加成效果。`,
        ctx.controllerId
      );
      continue;
    }
    if (resolveEffectClause(bonusCheck.strippedLine, ctx)) {
      resolvedAny = true;
    }
  }
  if (!resolvedAny) {
    ctx.addLog(
      `${ctx.stackItem.name} resolved (use Manual controls if additional state changes are needed).`,
      `${ctx.stackItem.nameZh} 已結算（若含特殊規則可使用手動輔助調整）。`,
      ctx.controllerId
    );
  }
  return resolvedAny;
}
