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
  openNameCard: (
    playerId: string,
    slug: string,
    sourceInstanceId: string,
    sourceName: string,
    prompt: string,
    filterType?: string,
    payload?: Record<string, unknown>
  ) => void;
  revealCards: (
    playerId: string,
    sourceName: string,
    cards: CardInstance[],
    noteZh: string
  ) => void;
  onNegated: (casterId: string, targetControllerId: string) => void;
  onObjectEntered: (controllerId: string, card: CardInstance) => void;
  banishFromMemory: (playerId: string, indices: number[]) => CardInstance[];
  levelUpChampion: (playerId: string) => boolean;
  delevelChampion: (playerId: string) => boolean;
  transformCard: (targetInstanceId: string, wakeUp?: boolean) => boolean;
  restUnit: (targetInstanceId: string, rested: boolean) => void;
  destroyOrBanish: (targetInstanceId: string, toZone: 'graveyard' | 'banishment' | 'hand' | 'memory', isSacrifice?: boolean) => void;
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
  return text
    .replace(/\*\*/g, '')
    .replace(/\*(.*?)\*/g, '$1')
    .replace(/\s*\[POWER\]/gi, ' power')
    .replace(/\s*\[LIFE\]/gi, ' life');
}

export function hasKeyword(card: Pick<CardInstance, 'effect'>, keyword: string): boolean {
  if (!card.effect) return false;
  // Strip parenthetical reminder text e.g. "(unless permitted by true sight)" so it doesn't cause false keyword matches
  const withoutReminder = stripMarkdown(card.effect).replace(/\([^)]*\)/g, ' ');
  return new RegExp(`\\b${keyword}\\b`, 'i').test(withoutReminder);
}

export function hasEffectiveOmnishroud(card: CardInstance): boolean {
  return hasKeyword(card, 'Omnishroud');
}

export function hasEffectiveStealth(state: GameState, card: CardInstance): boolean {
  if (
    card.grantedStealthUntilTurn !== undefined &&
    card.grantedStealthUntilTurn >= state.turnNumber
  ) {
    return true;
  }
  return hasKeyword(card, 'Stealth');
}

export function getKindleLimit(card: Pick<CardInstance, 'effect'>): number {
  const m = stripMarkdown(card.effect ?? '').replace(/\([^)]*\)/g, ' ').match(/\bKindle (\d+)\b/i);
  return m ? parseInt(m[1], 10) : 0;
}

export function getEphemerateCost(player: PlayerState, card: CardInstance): number | null {
  const raw = stripMarkdown(card.effect ?? '');
  for (const rawLine of raw.split(/\n+/)) {
    const line = rawLine.trim();
    if (!/\bEphemerate\b/i.test(line)) continue;
    const bonus = checkLineBonusConditions(player, card, line);
    if (!bonus.ok) continue;
    const m = bonus.strippedLine.match(/\bEphemerate\s*[—:-]\s*\((\d+)\)/i);
    if (m) return parseInt(m[1], 10);
  }
  return null;
}

export function hasEffectiveSpellshroud(
  state: GameState,
  ownerPlayer: PlayerState | undefined,
  card: CardInstance
): boolean {
  if (
    card.grantedSpellshroudUntilTurn !== undefined &&
    card.grantedSpellshroudUntilTurn >= state.turnNumber
  ) {
    return true;
  }
  const raw = stripMarkdown(card.effect ?? '').replace(/\([^)]*\)/g, ' ');
  for (const rawLine of raw.split(/\n+/)) {
    const line = rawLine.trim();
    if (!line || !/\bspellshroud\b/i.test(line)) continue;
    // Ignore lines that only grant spellshroud to OTHER objects or on activated/triggered abilities
    if (/^(?:On Enter|On Attack|On Death|On Leave)\b/i.test(line)) continue;
    if (/until end of turn|until the beginning of/i.test(line)) continue;
    if (/(?:champions you control|other objects you control|your champion and|linked weapon|you have)\s+(?:have|has|gain|gains)\s+spellshroud/i.test(line)) continue;
    if (line.includes(':') && /\[REST\]|\(\d+\)|Banish|Sacrifice|Return/i.test(line.slice(0, line.indexOf(':')))) continue;
    if (ownerPlayer) {
      const bonus = checkLineBonusConditions(ownerPlayer, card, line);
      if (!bonus.ok) continue;
    }
    return true;
  }
  if (ownerPlayer) {
    // Field auras granting Spellshroud
    for (const f of ownerPlayer.field) {
      if (f.slug === 'the-majestic-spirit' && card.types.includes('CHAMPION')) return true;
      if (f.slug === 'tome-of-abyssal-heaven' && f.instanceId !== card.instanceId) return true;
      if (
        f.slug === 'twilight-slime' &&
        matchesClassBonus(ownerPlayer, f) &&
        (card.types.includes('CHAMPION') ||
          (f.instanceId !== card.instanceId && card.subtypes.includes('SLIME')))
      ) {
        return true;
      }
    }
  }
  return false;
}

export function hasEffectiveReservable(player: PlayerState, card: CardInstance): boolean {
  if (card.grantedReservable) return true;
  if (card.slug === 'dissonant-fractal') {
    const otherPhantasias = player.field.filter(
      (u) => u.types.includes('PHANTASIA') && u.instanceId !== card.instanceId
    ).length;
    return otherPhantasias >= 2;
  }
  // Aura-granting cards (their text mentions "have reservable" for OTHER objects, not themselves)
  if (card.slug !== 'cordelia-aurous-kaiser' && card.slug !== 'the-eternal-kingdom') {
    if (hasKeyword(card, 'Reservable')) return true;
  }
  if (
    card.types.includes('TOKEN') &&
    player.field.some((u) => u.slug === 'cordelia-aurous-kaiser' && matchesClassBonus(player, u))
  ) {
    return true;
  }
  if (
    card.types.includes('DOMAIN') &&
    player.field.some((u) => u.slug === 'the-eternal-kingdom' && matchesClassBonus(player, u))
  ) {
    return true;
  }
  return false;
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

export function getLinkRequirement(effectText: string | null | undefined): {
  isLink: boolean;
  allowedTypes?: string[];
  requiredSubtype?: string;
  labelZh: string;
} | null {
  const text = stripMarkdown(effectText ?? '');
  for (const rawLine of text.split(/\n+/)) {
    const l = rawLine.trim();
    const m = l.match(/^(?:([A-Za-z]+)\s+)?(Ally|Weapon|Item|Unit|Object|Domain)\s+Link\b/i);
    if (m) {
      const sub = m[1]?.toUpperCase();
      const baseType = m[2].toUpperCase();
      const allowedTypes =
        baseType === 'ALLY'
          ? ['ALLY']
          : baseType === 'WEAPON'
            ? ['WEAPON']
            : baseType === 'ITEM'
              ? ['ITEM']
              : baseType === 'DOMAIN'
                ? ['DOMAIN']
                : baseType === 'UNIT'
                  ? ['ALLY', 'CHAMPION']
                  : undefined;
      return {
        isLink: true,
        allowedTypes,
        requiredSubtype: sub && !['AN', 'A', 'THE'].includes(sub) ? sub : undefined,
        labelZh: `連結目標（${sub ? `${sub} ` : ''}${baseType}）`,
      };
    }
  }
  return null;
}

export function hasLinkShield(card: CardInstance, player?: PlayerState): boolean {
  const text = stripMarkdown(card.effect ?? '');
  for (const rawLine of text.split(/\n+/)) {
    const l = rawLine.trim();
    if (!/\bLink Shield\b/i.test(l)) continue;
    if (player) {
      const check = checkLineBonusConditions(player, card, l);
      if (!check.ok) continue;
    }
    return true;
  }
  return false;
}

export function getLinkedBuffs(
  player: PlayerState,
  target: CardInstance
): { powerDelta: number; lifeDelta: number; keywords: string[] } {
  let powerDelta = 0;
  let lifeDelta = 0;
  const keywords: string[] = [];
  for (const f of player.field) {
    if (f.linkedToInstanceId !== target.instanceId) continue;
    const text = stripMarkdown(f.effect ?? '');
    for (const rawLine of text.split(/\n+/)) {
      const l = rawLine.trim();
      if (!/\bLinked\s+(?:ally|weapon|object|unit)\b/i.test(l)) continue;
      const check = checkLineBonusConditions(player, f, l);
      if (!check.ok) continue;
      const s = check.strippedLine;
      const pM = s.match(/\+(\d+)\s*power\b/i);
      if (pM) powerDelta += parseInt(pM[1], 10);
      const lM = s.match(/\+(\d+)\s*life\b/i);
      if (lM) lifeDelta += parseInt(lM[1], 10);
      for (const kw of ['vigor', 'stealth', 'taunt', 'spellshroud', 'intercept', 'steadfast', 'true sight']) {
        if (new RegExp(`has\\s+(?:[^.]*\\b)?${kw}\\b`, 'i').test(s)) {
          keywords.push(kw);
        }
      }
    }
  }
  return { powerDelta, lifeDelta, keywords };
}

export function getBrewRequirements(
  effectText: string | null | undefined
): Array<{ count: number; trait: string }> | null {
  const text = stripMarkdown(effectText ?? '');
  const m = text.match(/\bBrew\s*[—:-]\s*([^\n.(]+)/i);
  if (!m) return null;
  const parts = m[1].split(/,\s*|\s+and\s+/i).map((p) => p.trim()).filter(Boolean);
  const reqs: Array<{ count: number; trait: string }> = [];
  for (const part of parts) {
    const pm = part.match(/^(a|an|one|two|three|four|five|six|\d+)\s+([A-Za-z][A-Za-z\s-]*)$/i);
    if (pm) {
      const cnt = parseNum(pm[1]);
      const rawTrait = pm[2].trim().toUpperCase().replace(/S$/, '');
      reqs.push({ count: cnt, trait: rawTrait });
    }
  }
  return reqs.length > 0 ? reqs : null;
}

export function getOnChargeSpec(
  card: CardInstance,
  player: PlayerState
): { threshold: number; clause: string } | null {
  const text = stripMarkdown(card.effect ?? '');
  for (const rawLine of text.split(/\n+/)) {
    const l = rawLine.trim();
    if (!/\bOn Charge\s+\d+/i.test(l)) continue;
    const check = checkLineBonusConditions(player, card, l);
    if (!check.ok) continue;
    const m = check.strippedLine.match(/^On Charge\s+(\d+)\s*:\s*([\s\S]+)$/i);
    if (m) {
      return { threshold: parseInt(m[1], 10), clause: m[2].trim() };
    }
  }
  return null;
}

export function getMultistrikeCount(card: CardInstance, player?: PlayerState): number {
  const text = stripMarkdown(card.effect ?? '');
  const numM = text.match(/\bMultistrike\s+(\d+)\b/i);
  if (numM) return parseInt(numM[1], 10);
  if (/\bMultistrike\s+X\b/i.test(text) && player) {
    return player.field.filter(
      (f) => f.linkedToInstanceId === card.instanceId && (f.subtypes.includes('PROGRAM') || /program/i.test(f.name))
    ).length;
  }
  return 0;
}

export function getStarcallingCost(card: Pick<CardInstance, 'effect'>): number | null {
  const raw = (card.effect ?? '').replace(/\*\*/g, '');
  const m = raw.match(/\bStarcalling\s*[—:-]\s*\((\d+)\)/i);
  return m ? parseInt(m[1], 10) : null;
}

export function hasAethercalling(card: CardInstance, player: PlayerState): boolean {
  const text = stripMarkdown(card.effect ?? '');
  for (const rawLine of text.split(/\n+/)) {
    const l = rawLine.trim();
    if (!/\bAethercalling\b/i.test(l)) continue;
    const check = checkLineBonusConditions(player, card, l);
    if (check.ok) return true;
  }
  return false;
}

export function resolveCascadeBlock(fullText: string, ctx: EffectContext): boolean {
  if (!/\bCascade\s*[—:-]/i.test(fullText) || !ctx.source) return false;
  const startIdx = fullText.search(/\bCascade\s*[—:-]/i);
  const lines = fullText.slice(startIdx).split(/\n+/).map((l) => l.trim()).filter(Boolean);
  const bullets = lines.slice(1).filter((l) => /^[•\-*]/.test(l));
  if (bullets.length === 0) return false;

  ctx.source.cascadeCount = (ctx.source.cascadeCount ?? 0) + 1;
  const step = ctx.source.cascadeCount;

  for (const b of bullets) {
    const m = b.match(/^[•\-*]\s*([^—:-]+)[—:-]\s*(.+)$/);
    if (!m) continue;
    const nums = (m[1].match(/\d+/g) ?? []).map((n) => parseInt(n, 10));
    if (nums.includes(step)) {
      const branch = m[2].trim();
      ctx.addLog(
        `${ctx.stackItem.name} (Cascade #${step}): ${branch}`,
        `${ctx.stackItem.nameZh}【Cascade 第 ${step} 階】觸發：${branch}`,
        ctx.controllerId
      );
      resolveEffectClause(branch, ctx);
      return true;
    }
  }
  ctx.addLog(
    `${ctx.stackItem.name} (Cascade #${step}): no matching cascade step.`,
    `${ctx.stackItem.nameZh}【Cascade 第 ${step} 階】無對應階段效果。`,
    ctx.controllerId
  );
  return true;
}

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
  // Inherited Effects: Spirit of Chess (non-advanced Chessman) & Spirit of Slime (basic element Slime)
  const champForEl = player.field.find((c) => c.instanceId === player.championInstanceId);
  const lineageSlugs = new Set([
    ...(champForEl ? [champForEl.slug] : []),
    ...((champForEl?.lineageCards ?? []).map((lc) => lc.slug)),
  ]);
  const isAdvancedEl = card.elements.some((el) => ADVANCED_ELEMENTS.has(el.toUpperCase()));
  if (lineageSlugs.has('spirit-of-chess') && card.subtypes?.includes('CHESSMAN') && !isAdvancedEl) {
    return { ok: true, missing: [] };
  }
  if (lineageSlugs.has('spirit-of-slime') && card.subtypes?.includes('SLIME') && !isAdvancedEl) {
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
  card: Pick<CardInstance, 'costReserve' | 'costMemory' | 'classes' | 'elements' | 'effect' | 'types' | 'subtypes'> & { name?: string },
  mode: 'PLAY_CARD' | 'MATERIALIZE',
  state?: GameState
): number {
  let cost = mode === 'MATERIALIZE' ? (card.costMemory ?? 0) : (card.costReserve ?? 0);
  const text = stripMarkdown(card.effect ?? '');
  const champ = player.field.find((c) => c.instanceId === player.championInstanceId);
  const isSpell = card.subtypes?.includes('SPELL') ?? false;
  const isAeneanSpell = isSpell && (card.subtypes?.includes('AENEAN') || /\bAenean\b/i.test(card.name ?? ''));
  const elysianBonus =
    isAeneanSpell && player.field.some((f) => hasKeyword(f, 'Elysian Aura')) ? 2 : 0;
  const effectiveLv = (champ?.level ?? 0) + (isSpell ? (champ?.counters['empower'] ?? 0) : 0) + elysianBonus;
  const targetVerb = mode === 'MATERIALIZE' ? 'materialize' : 'activate';

  // Official Keyword #28: Aenean Progression (+2 cost per resolved Aenean Progression card this game)
  if (mode === 'PLAY_CARD' && hasKeyword(card, 'Aenean Progression')) {
    cost += 2 * (player.aeneanProgressionCount ?? 0);
  }

  // Inherited Effect: Mordred, Burnished Avenger ("[Mordred Bonus] As long as Mordred has leveled up this turn, the first attack card you activate this turn costs 2 less to activate.")
  if (
    mode === 'PLAY_CARD' &&
    card.types?.includes('ATTACK') &&
    player.leveledUpThisTurn &&
    !(player.playedTypesThisTurn ?? []).includes('ATTACK') &&
    champ &&
    /Mordred/i.test(champ.name) &&
    (champ.slug === 'mordred-burnished-avenger' || (champ.lineageCards ?? []).some((lc) => lc.slug === 'mordred-burnished-avenger'))
  ) {
    cost -= 2;
  }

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

    // 4b. "As long as an opponent has N or more cards in their memory, this card costs X less"
    const oppMemMatch = clean.match(
      new RegExp(`As long as an opponent has (a|an|one|two|three|four|five|six|seven|eight|nine|ten|\\d+) or more cards in their memory,? this card costs (\\d+) less to ${targetVerb}`, 'i')
    );
    if (oppMemMatch && state) {
      const req = parseNum(oppMemMatch[1]);
      const oppHas = state.playerOrder.some(
        (pid) => pid !== player.id && (state.players[pid]?.memory.length ?? 0) >= req
      );
      if (oppHas) cost -= parseInt(oppMemMatch[2], 10);
      continue;
    }

    // 4c. "As long as you have N or more <el> element cards in your graveyard, this card costs X less"
    const gyElMatch = clean.match(
      new RegExp(`As long as you have (a|an|one|two|three|four|five|six|seven|eight|nine|ten|\\d+) or more (\\w+) element cards in your graveyard,? this card costs (\\d+) less to ${targetVerb}`, 'i')
    );
    if (gyElMatch) {
      const req = parseNum(gyElMatch[1]);
      const el = gyElMatch[2].toUpperCase();
      const cnt = player.graveyard.filter((c) => c.elements.some((e) => e.toUpperCase() === el)).length;
      if (cnt >= req) cost -= parseInt(gyElMatch[3], 10);
      continue;
    }

    // 4d. "This card costs X less to activate for each of up to M <trait> objects you control" (e.g. Spectral Diffusion)
    const upToTraitMatch = clean.match(
      new RegExp(`this card costs (\\d+) less to ${targetVerb} for each of up to (\\S+) (\\w+) objects? you control`, 'i')
    );
    if (upToTraitMatch) {
      const per = parseInt(upToTraitMatch[1], 10);
      const cap = parseNum(upToTraitMatch[2]);
      const trait = upToTraitMatch[3].toLowerCase();
      const cnt = player.field.filter((u) =>
        trait === 'ephemeral'
          ? Boolean(u.ephemeral)
          : trait === 'token'
            ? u.types.includes('TOKEN')
            : u.types.includes(trait.toUpperCase()) ||
              u.subtypes.includes(trait.toUpperCase()) ||
              u.elements.includes(trait.toUpperCase())
      ).length;
      cost -= per * Math.min(cap, cnt);
      continue;
    }

    // 4e. "This card costs X less to activate for each token object you control" (e.g. Blade of Creation)
    const perTokenMatch = clean.match(
      new RegExp(`this card costs (\\d+) less to ${targetVerb} for each token(?: object)? you control`, 'i')
    );
    if (perTokenMatch) {
      const per = parseInt(perTokenMatch[1], 10);
      const cnt = player.field.filter((u) => u.types.includes('TOKEN')).length;
      cost -= per * cnt;
      continue;
    }

    // 4f. "As long as an opponent controls N or more units, this card costs X less" (e.g. Besieged Slash)
    const oppUnitsMatch = clean.match(
      new RegExp(`As long as an opponent controls (\\S+) or more units,? this card costs (\\d+) less to ${targetVerb}`, 'i')
    );
    if (oppUnitsMatch && state) {
      const req = parseNum(oppUnitsMatch[1]);
      const oppHas = state.playerOrder.some(
        (pid) =>
          pid !== player.id &&
          state.players[pid].field.filter((u) => u.types.includes('ALLY') || u.types.includes('CHAMPION')).length >= req
      );
      if (oppHas) cost -= parseInt(oppUnitsMatch[2], 10);
      continue;
    }

    // 4g. "As long as you've activated a <Type> card this turn, this card costs X less" (e.g. Acolyte of Cultivation, Royal Line Defense)
    const actTypeMatch = clean.match(
      new RegExp(`As long as you(?:'ve|’ve| have) activated (?:a|an) (\\w+) card this turn,? this card costs (\\d+) less to ${targetVerb}`, 'i')
    );
    if (actTypeMatch) {
      const reqType = actTypeMatch[1].toUpperCase();
      if ((player.playedTypesThisTurn ?? []).includes(reqType)) {
        cost -= parseInt(actTypeMatch[2], 10);
      }
      continue;
    }

    // 4h. "As long as a card activation has been negated this turn, this card costs X less" (e.g. Dawn's Reversal)
    const negTurnMatch = clean.match(
      new RegExp(`As long as a card activation has been negated this turn,? this card costs (\\d+) less to ${targetVerb}`, 'i')
    );
    if (negTurnMatch && state?.negatedThisTurn) {
      cost -= parseInt(negTurnMatch[1], 10);
      continue;
    }

    // 4i. "This card costs X less to activate if your champion is distant / has leveled up this turn"
    const champDistMatch = clean.match(
      new RegExp(`this card costs (\\d+) less to ${targetVerb} if your champion is distant`, 'i')
    );
    if (champDistMatch && champ?.distant) {
      cost -= parseInt(champDistMatch[1], 10);
      continue;
    }
    const champLvUpMatch = clean.match(
      new RegExp(`this card costs (\\d+) less to ${targetVerb} if your champion has leveled up this turn`, 'i')
    );
    if (champLvUpMatch && player.leveledUpThisTurn) {
      cost -= parseInt(champLvUpMatch[1], 10);
      continue;
    }

    // 4j. "This card costs X less to activate for every two <counter> counters on your champion" (e.g. Arclight Onslaught)
    const perTwoCntMatch = clean.match(
      new RegExp(`this card costs (\\d+) less to ${targetVerb} for every two (\\w+) counters on your champion`, 'i')
    );
    if (perTwoCntMatch && champ) {
      const per = parseInt(perTwoCntMatch[1], 10);
      const cnt = champ.counters[perTwoCntMatch[2].toLowerCase()] ?? 0;
      cost -= per * Math.floor(cnt / 2);
      continue;
    }

    // 4k. "This card costs X less to activate if you control a(n) <sub/type>"
    const ifCtrlMatch = clean.match(
      new RegExp(`this card costs (\\d+) less to ${targetVerb} if you control (?:a|an) (\\w+)(?: (\\w+))?`, 'i')
    );
    if (ifCtrlMatch) {
      const t1 = ifCtrlMatch[2].toUpperCase();
      const t2 = ifCtrlMatch[3]?.toUpperCase();
      const ok = player.field.some(
        (u) =>
          (u.types.includes(t1) || u.subtypes.includes(t1) || u.elements.includes(t1)) &&
          (!t2 || t2 === 'OBJECT' || u.types.includes(t2) || u.subtypes.includes(t2))
      );
      if (ok) cost -= parseInt(ifCtrlMatch[1], 10);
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

  // Cost increase effects (Jianyu, Fate's Premonition, Kingdom's Divide, Chains of Absolution, Dawn of Ashes)
  if (mode === 'PLAY_CARD' && state && card.name) {
    const lowName = card.name.toLowerCase();
    for (const pid of state.playerOrder) {
      const pl = state.players[pid];
      if (!pl) continue;
      for (const f of pl.field) {
        if (f.slug === 'jianyu-fates-premonition' && f.chosenCardName) {
          if (f.chosenCardName.toLowerCase() === lowName) {
            const phanCount = pl.field.filter((u) => u.types.includes('PHANTASIA')).length;
            cost += 2 + phanCount;
          }
        }
        if (f.slug === 'dawn-of-ashes' && !card.elements.some((e) => e.toUpperCase() === 'NORM')) {
          cost += 1;
        }
      }
    }
    for (const tax of state.namedCardTaxes ?? []) {
      if (tax.cardName.toLowerCase() !== lowName) continue;
      if (tax.affectedPlayerId && tax.affectedPlayerId !== player.id) continue;
      if (tax.banishedCardInstanceId) {
        const stillBanished = state.playerOrder.some((pid) =>
          state.players[pid].banishment.some((b) => b.instanceId === tax.banishedCardInstanceId)
        );
        if (!stillBanished) continue;
      }
      cost += tax.extraCost;
    }
  }

  return Math.max(0, cost);
}

export interface ParsedActivatedAbility {
  costType: 'REST' | 'BANISH' | 'SACRIFICE' | 'LINEAGE_RELEASE' | 'NONE';
  reserveCost: number;
  requiresRest: boolean;
  requiresBanish: boolean;
  requiresSacrifice?: boolean;
  lineageReleaseCard?: CardInstance;
  requiredCounter?: { type: string; count: number };
  deductCounterOnResolution?: boolean;
  banishGraveyardFire?: number;
  slowOnly?: boolean;
  onceOnly?: boolean;
  oncePerTurn?: boolean;
  abilityIndex?: number;
  label: string;
  labelZh: string;
  effectClause: string;
}

export function getActivatedAbilities(
  card: CardInstance,
  player?: PlayerState,
  state?: GameState
): ParsedActivatedAbility[] {
  const results: ParsedActivatedAbility[] = [];
  // Check Lineage Release on Champion's inner lineage first (e.g. Guo Jia, Blessed Scion under Lv.3 Guo Jia, Heaven's Favored)
  if (card.types.includes('CHAMPION') && card.lineageCards && card.lineageCards.length > 1) {
    const innerLineage = card.lineageCards.slice(0, -1);
    for (let i = innerLineage.length - 1; i >= 0; i--) {
      const inner = innerLineage[i];
      const innerText = stripMarkdown(inner.effect ?? '');
      const lrMatch = innerText.match(/Lineage Release\s*[—:-]\s*([^\n]+)/i);
      if (lrMatch) {
        const lrEffect = lrMatch[1].trim();
        const needsStack = /\bnegate\b/i.test(lrEffect);
        // Official restriction on Ciel, Omenbringer: "Activate this ability only if you have six or more omens."
        if (inner.slug === 'ciel-omenbringer' && player) {
          const omenCnt = player.banishment.filter((b) => (b.counters?.['omen'] ?? 0) > 0).length;
          if (omenCnt < 6) continue;
        }
        // Official targeting check for Guo Jia, Blessed Scion: only active when stack has an activation/trigger targeting a Fatestone or Fatebound you control (if state & player provided)
        if (inner.slug === 'guo-jia-blessed-scion' && state && player) {
          if (state.stack.length === 0) continue;
          const fateIds = new Set(
            player.field
              .filter(
                (u) =>
                  u.subtypes.includes('FATESTONE') ||
                  u.subtypes.includes('FATEBOUND') ||
                  /fatestone|fatebound/i.test(u.name)
              )
              .map((u) => u.instanceId)
          );
          const hasMatchingTarget = state.stack.some(
            (it) =>
              it.targetIds.some((t) => fateIds.has(t)) ||
              (fateIds.size > 0 && it.controllerId !== player.id && it.targetIds.length === 0 && /\b(fatestone|fatebound|all non-champion|all items|all allies|destroy all)\b/i.test(it.cardSnapshot?.effect ?? ''))
          );
          if (!hasMatchingTarget) continue;
        }
        if (!needsStack || !state || state.stack.length > 0) {
          results.push({
            costType: 'LINEAGE_RELEASE',
            reserveCost: 0,
            requiresRest: false,
            requiresBanish: false,
            lineageReleaseCard: inner,
            abilityIndex: results.length,
            label: `Lineage Release (${inner.name}): ${lrEffect}`,
            labelZh: `血脈解放：${inner.nameZh || inner.name}`,
            effectClause: `LINEAGE_RELEASE::${inner.slug}::${lrEffect}`,
          });
        }
      }
    }
  }

  const text = stripMarkdown(card.effect ?? '');
  if (!text) return results;
  const escaped = card.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const norm = text.replace(new RegExp(escaped, 'g'), 'CARDNAME');

  // Match Diao Chan, Enchantress Inherited Effect (also inherited by higher-level Diao Chan champions)
  const hasDiaoChanInherited =
    card.slug === 'diao-chan-enchantress' ||
    card.lineage?.includes('Diao Chan, Enchantress') ||
    /Inherited Effect\s*[—-]\s*\[REST\]:\s*Activate a Reaction Spell card from your memory/i.test(norm);
  if (hasDiaoChanInherited && card.types.includes('CHAMPION')) {
    results.push({
      costType: 'REST',
      reserveCost: 0,
      requiresRest: true,
      requiresBanish: false,
      abilityIndex: results.length,
      label: 'Activate a Reaction Spell card from your memory (opponent turn only)',
      labelZh: '從記憶區施放一張 Reaction 法術（移除 glimmer 指示物）',
      effectClause: 'DIAO_CHAN_MEMORY_SPELL',
    });
  }

  // Match lines like: "(6), [REST]: Transform..." or "(3), Banish CARDNAME: ..." or "Sacrifice CARDNAME: ..." or "[REST]: ..."
  const lines = norm.split(/\n+/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || /^(?:On Enter|On Attack|On Death|On Hit|On Leave)\b/i.test(line)) continue;
    if (/^Lineage Release\b/i.test(line)) continue;

    if (player) {
      const bonus = checkLineBonusConditions(player, card, line);
      if (!bonus.ok) continue;
    }

    const colonIdx = line.indexOf(':');
    if (colonIdx <= 0) continue;

    const costPart = line.slice(0, colonIdx);
    const effectClause = line.slice(colonIdx + 1).trim();
    if (!effectClause) continue;

    const hasRest = /\[REST\]|\bRest CARDNAME\b/i.test(costPart);
    const hasBanish = /\bBanish CARDNAME\b/i.test(costPart);
    const hasSacrifice = /\bSacrifice CARDNAME\b/i.test(costPart);
    const numCostMatch = costPart.match(/\((\d+)\)/);
    if (!hasRest && !hasBanish && !hasSacrifice && !numCostMatch) continue;

    // Enforce "Activate this ability only once." (e.g. Fabled Emerald Fatestone suppress ability)
    const onceOnly = /Activate this ability only once\.(?!\s*per turn)/i.test(effectClause) && !/once per turn/i.test(effectClause);
    if (onceOnly && (card.abilityActivationCount ?? 0) >= 1) continue;

    const oncePerTurn = /Activate this ability only once per turn/i.test(effectClause);
    const slowOnly = /at slow speed/i.test(effectClause);

    // Check "Activate this ability only if there are N or more <type> counters on CARDNAME" (e.g. Craggy Fatestone)
    const selfCtrReq = effectClause.match(
      /Activate this ability only if there are (a|an|one|two|three|four|five|six|\d+) or more (\w+) counters? on CARDNAME/i
    );
    if (selfCtrReq) {
      const needCtr = parseNum(selfCtrReq[1]);
      const ctrType = selfCtrReq[2].toLowerCase();
      if ((card.counters[ctrType] ?? 0) < needCtr) continue;
    }

    // Check "Activate this ability only if you control three or more phantasias" (e.g. Crystalline Mirror)
    if (player) {
      const phanReqMatch = effectClause.match(
        /Activate this ability only if you control (a|an|one|two|three|four|five|\d+) or more phantasias/i
      );
      if (phanReqMatch) {
        const reqPhan = parseNum(phanReqMatch[1]);
        const havePhan = player.field.filter((u) => u.types.includes('PHANTASIA')).length;
        if (havePhan < reqPhan) continue;
      }
    }

    let reserveCost = numCostMatch ? parseInt(numCostMatch[1], 10) : 0;

    // Apply "This ability costs (LV) less to activate" (e.g. Fatestone of Revelations)
    if (player && /This ability costs \(?LV\)? less to activate/i.test(effectClause)) {
      const champ = player.field.find((c) => c.instanceId === player.championInstanceId);
      reserveCost = Math.max(0, reserveCost - (champ?.level ?? 0));
    }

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

    // Check "Banish two fire element cards from your graveyard" in costPart (e.g. Fatestone of Unrelenting)
    let banishGraveyardFire: number | undefined;
    const banFireM = costPart.match(/Banish (a|an|one|two|three|four|\d+) fire element cards? from your graveyard/i);
    if (banFireM) {
      banishGraveyardFire = parseNum(banFireM[1]);
    }

    // Check "remove X <type> counters from your champion" requirement inside effectClause OR costPart
    let requiredCounter: { type: string; count: number } | undefined;
    let deductCounterOnResolution = false;
    const costCounterMatch = costPart.match(
      /remove (a|an|one|two|three|four|five|six|seven|eight|nine|ten|\d+) (\w+) counters? from your champion/i
    );
    const effCounterMatch = effectClause.match(
      /remove (a|an|one|two|three|four|five|six|seven|eight|nine|ten|\d+) (\w+) counters? from your champion/i
    );
    if (costCounterMatch) {
      requiredCounter = {
        count: parseNum(costCounterMatch[1]),
        type: costCounterMatch[2].toLowerCase(),
      };
      deductCounterOnResolution = false;
    } else if (effCounterMatch) {
      requiredCounter = {
        count: parseNum(effCounterMatch[1]),
        type: effCounterMatch[2].toLowerCase(),
      };
      // "You may remove N quest counters from your champion. If you do, wake up and transform CARDNAME."
      // MUST deduct during resolution (NOT upfront on activation!), otherwise double-deduction breaks transform!
      deductCounterOnResolution = /\bYou may remove\b/i.test(effectClause);
    }

    const costType = hasBanish ? 'BANISH' : hasSacrifice ? 'SACRIFICE' : hasRest ? 'REST' : 'NONE';
    const isTransform = /\btransform\b/i.test(effectClause);
    results.push({
      costType,
      reserveCost,
      requiresRest: hasRest,
      requiresBanish: hasBanish,
      requiresSacrifice: hasSacrifice,
      requiredCounter,
      deductCounterOnResolution,
      banishGraveyardFire,
      slowOnly,
      onceOnly,
      oncePerTurn,
      abilityIndex: results.length,
      label: effectClause,
      labelZh: isTransform
        ? '🔄 翻面轉化'
        : hasBanish
          ? '放逐發動效果'
          : hasSacrifice
            ? '犧牲發動效果'
            : hasRest
              ? '橫置發動效果'
              : '發動效果',
      effectClause,
    });
  }

  return results;
}

export function getActivatedAbility(
  card: CardInstance,
  player?: PlayerState,
  state?: GameState,
  abilityIndex = 0
): ParsedActivatedAbility | null {
  const list = getActivatedAbilities(card, player, state);
  if (list.length === 0) return null;
  return list[abilityIndex] ?? list[0];
}

const CUSTOM_EFFECTS: Record<string, EffectHandler> = {
  'spirit-of-fire': ({ controllerId, addLog }) => {
    addLog('Spirit of Fire entered the field.', '火焰之靈進入戰場。', controllerId);
  },
  'spirit-of-wind': ({ controllerId, addLog }) => {
    addLog('Spirit of Wind entered the field.', '風之靈進入戰場。', controllerId);
  },
  'guo-jia-chosen-disciple': ({ state, controllerId, revealCards, onObjectEntered, addLog }) => {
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
    if (player.materialDeck.length > 0) {
      revealCards(
        controllerId,
        'Guo Jia, Chosen Disciple',
        player.materialDeck,
        '【進場時】展示物質牌組中的所有牌，尋找記憶費用最低的 Fatestone 王權牌！'
      );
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
      onObjectEntered(controllerId, chosen);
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
  'coiled-fatestone': ({ state, controllerId, drawCards, addLog }) => {
    // Official On Enter: Discard two cards at random. For each fire element card discarded this way, draw a card.
    const player = state.players[controllerId];
    if (!player) return;
    let fireCount = 0;
    const discardedNames: string[] = [];
    for (let i = 0; i < 2 && player.hand.length > 0; i++) {
      const idx = Math.floor(Math.random() * player.hand.length);
      const [d] = player.hand.splice(idx, 1);
      d.zone = 'graveyard';
      player.graveyard.push(d);
      discardedNames.push(d.nameZh || d.name);
      if (d.elements.some((e) => e.toUpperCase() === 'FIRE')) fireCount++;
    }
    if (fireCount > 0) drawCards(controllerId, fireCount);
    addLog(
      `Coiled Fatestone (On Enter): discarded ${discardedNames.length} card(s) at random (${fireCount} fire -> drew ${fireCount}).`,
      `Coiled Fatestone【進場時】：隨機棄置 ${discardedNames.join('、') || '0 張牌'}（含 ${fireCount} 張火屬性 → 抽 ${fireCount} 張牌）！`,
      controllerId
    );
  },
  'coiled-fatestone-ability': ({ state, source, controllerId, dealDamage, transformCard, addLog }) => {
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
  'idle-fatestone': ({ controllerId, openDeckView }) => {
    // Official On Enter: Look at the top four cards of your deck and then put them back in any order (PRIVATE — NOT public Reveal!)
    openDeckView(controllerId, 4, 'TOP_ONLY', 'Idle Fatestone', 0);
  },
  'idle-fatestone-ability': ({ state, source, controllerId, transformCard, revealCards, addLog }) => {
    const player = state.players[controllerId];
    if (!player || player.mainDeck.length === 0) return;
    const top = player.mainDeck[0];
    const cost = top.costReserve ?? 0;
    revealCards(
      controllerId,
      'Idle Fatestone',
      [top],
      `展示牌庫頂的 ${top.nameZh || top.name}（儲備費用 ${cost}，為${cost % 2 === 0 ? '偶數 → 放 1 個 buff 指示物' : '奇數 → 轉化翻面'}）！`
    );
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
  'rictus-tiding': ({ state, controllerId, addLog, openDeckView, revealCards }) => {
    const player = state.players[controllerId];
    if (!player || player.mainDeck.length === 0) return;
    const top2 = player.mainDeck.slice(0, 2);
    if (top2.length === 1) {
      const c1 = player.mainDeck.shift()!;
      revealCards(
        controllerId,
        'Rictus Tiding',
        [c1],
        `展示牌庫頂的 1 張牌（${c1.nameZh || c1.name}，R:${c1.costReserve ?? 0}），放入記憶區！`
      );
      c1.zone = 'memory';
      player.memory.push(c1);
      addLog('Rictus Tiding put top card into Memory.', 'Rictus Tiding 將牌庫頂 1 張牌放入記憶區。', controllerId);
      return;
    }
    const c0Cost = top2[0].costReserve ?? 0;
    const c1Cost = top2[1].costReserve ?? 0;
    const totalCost = c0Cost + c1Cost;
    revealCards(
      controllerId,
      'Rictus Tiding',
      top2,
      `展示牌庫頂 2 張牌：${top2[0].nameZh || top2[0].name} (R:${c0Cost}) + ${top2[1].nameZh || top2[1].name} (R:${c1Cost}) = 總和 ${totalCost}${
        totalCost === 8 ? '（剛好為 8！兩張皆放入記憶區！）' : '（非 8，選擇 1 張放入記憶區，另一張放回牌庫底）'
      }`
    );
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
  'frostbind': (ctx) => {
    promptNegateUnlessPay(ctx, {
      payCost: 2,
      destination: 'banishment',
      sourceLabel: 'Frostbind',
    });
  },
  'tidal-lock': (ctx) => {
    promptNegateUnlessPay(ctx, {
      payCost: 2,
      destination: 'banishment',
      sourceLabel: 'Tidal Lock',
    });
  },
  'glacial-binding': (ctx) => {
    promptNegateUnlessPay(ctx, {
      payCost: 3,
      destination: 'banishment',
      sourceLabel: 'Glacial Binding',
    });
  },
  'annul-spell': (ctx) => {
    promptNegateUnlessPay(ctx, {
      payCost: 3,
      destination: 'graveyard',
      sourceLabel: 'Annul Spell',
      filter: (it) => Boolean(it.cardSnapshot?.subtypes.includes('SPELL')),
      filterLabelZh: '法術（Spell）',
    });
  },
  'frozen-dismissal': (ctx) => {
    promptNegateUnlessPay(ctx, {
      payCost: 4,
      destination: 'banishment',
      sourceLabel: 'Frozen Dismissal',
      filter: (it) => Boolean(it.cardSnapshot?.types.includes('ALLY')),
      filterLabelZh: '盟友（Ally）',
    });
  },
  'chained-charge': (ctx) => {
    promptNegateUnlessPay(ctx, {
      payCost: 1,
      destination: 'graveyard',
      sourceLabel: 'Chained Charge',
    });
  },
  'flash-freeze': (ctx) => {
    const player = ctx.state.players[ctx.controllerId];
    const champ = player?.field.find((c) => c.instanceId === player.championInstanceId);
    const lv = champ?.level ?? 0;
    promptNegateUnlessPay(ctx, {
      payCost: lv,
      destination: 'banishment',
      sourceLabel: 'Flash Freeze',
      costReasonZh: `施放者勇者等級 LV = ${lv}`,
    });
  },
  'glimmering-refusal': (ctx) => {
    const player = ctx.state.players[ctx.controllerId];
    const phantasiaCount = player?.field.filter((c) => c.types.includes('PHANTASIA')).length ?? 0;
    promptNegateUnlessPay(ctx, {
      payCost: phantasiaCount,
      destination: 'banishment',
      sourceLabel: 'Glimmering Refusal',
      costReasonZh: `對手場上有 ${phantasiaCount} 張幻象（Phantasia），X = ${phantasiaCount}`,
    });
  },
  'blossoming-denial': (ctx) => {
    const { state, controllerId, healUnit, addLog, onObjectEntered } = ctx;
    promptNegateUnlessPay(ctx, {
      payCost: 3,
      destination: 'graveyard',
      sourceLabel: 'Blossoming Denial',
    });
    // Each opponent summons two Flowerbud tokens
    const tokenData = getTokenCardData('flowerbud');
    for (const pid of state.playerOrder) {
      if (pid === controllerId) continue;
      const opp = state.players[pid];
      for (let i = 0; i < 2; i++) {
        const tok: CardInstance = {
          instanceId: `token-fb-${Date.now()}-${Math.random().toString(36).slice(2, 6)}-${i}`,
          slug: tokenData?.slug ?? 'flowerbud',
          name: tokenData?.name ?? 'Flowerbud',
          nameZh: tokenData?.translation?.nameZh ?? 'Flowerbud 衍生物',
          types: tokenData?.types?.length ? [...tokenData.types] : ['TOKEN', 'PHANTASIA'],
          subtypes: tokenData?.subtypes ? [...tokenData.subtypes] : [],
          classes: tokenData?.classes ? [...tokenData.classes] : [],
          elements: tokenData?.elements?.length ? [...tokenData.elements] : ['NORM'],
          costMemory: 0,
          costReserve: 0,
          power: tokenData?.power ?? null,
          life: tokenData?.life ?? null,
          level: null,
          durability: null,
          speed: false,
          effect: tokenData?.effect ?? null,
          effectZh: tokenData?.translation?.effectZh ?? 'Flowerbud 衍生物',
          imageUrl: tokenData?.imageUrl ?? '',
          ownerId: pid,
          controllerId: pid,
          zone: 'field',
          rested: false,
          damage: 0,
          preventDamage: 0,
          powerMod: 0,
          lifeMod: 0,
          counters: {},
          lineage: [],
          scripted: true,
        };
        opp.field.push(tok);
        onObjectEntered(pid, tok);
      }
      addLog(
        `Blossoming Denial: ${opp.name} summoned 2 Flowerbud tokens.`,
        `Blossoming Denial：${opp.name} 召喚了 2 個 Flowerbud 衍生物。`,
        pid
      );
    }
    const player = state.players[controllerId];
    const champ = player?.field.find((c) => c.instanceId === player.championInstanceId);
    if (champ && (champ.level ?? 0) >= 5) {
      const totalPhan = state.playerOrder.reduce(
        (acc, pid) => acc + state.players[pid].field.filter((u) => u.types.includes('PHANTASIA')).length,
        0
      );
      if (totalPhan > 0) healUnit(champ.instanceId, totalPhan);
    }
  },
  'imperial-accord': (ctx) => {
    promptNegateUnlessPay(ctx, {
      payCost: 6,
      destination: 'banishment',
      sourceLabel: 'Imperial Accord',
      filter: (it) =>
        Boolean(
          it.cardSnapshot?.elements.some((e) => ADVANCED_ELEMENTS.has(e.toUpperCase()))
        ),
      filterLabelZh: '進階屬性卡牌',
    });
  },
  'surging-obstruction': (ctx) => {
    const targetItem = findNegatableStackItem(ctx.state, ctx.controllerId);
    const resCost = targetItem?.cardSnapshot?.costReserve ?? 0;
    const isOdd = resCost % 2 === 1;
    const payCost = isOdd ? 3 : 1;
    promptNegateUnlessPay(ctx, {
      payCost,
      destination: 'graveyard',
      sourceLabel: 'Surging Obstruction',
      costReasonZh: isOdd ? `目標儲備費用 ${resCost} 為奇數 → 須支付 (3)` : `目標儲備費用 ${resCost} 為偶數 → 須支付 (1)`,
    });
  },
  'horticounter': (ctx) => {
    const xCost = ctx.source?.costReserve ?? 1;
    promptNegateUnlessPay(ctx, {
      payCost: xCost,
      destination: 'banishment',
      sourceLabel: 'Horticounter',
      glimpseOnNegate: 3,
    });
  },
  'spellbreaking-clash': (ctx) => {
    promptNegateUnlessPay(ctx, {
      payCost: 3,
      destination: 'graveyard',
      sourceLabel: 'Spellbreaking Clash',
      filter: (it) =>
        it.kind === 'TRIGGER' || Boolean(it.cardSnapshot?.subtypes.includes('SPELL')),
      filterLabelZh: '法術或觸發效果',
    });
  },
  'suffocating-ash': (ctx) => {
    const player = ctx.state.players[ctx.controllerId];
    const champ = player?.field.find((c) => c.instanceId === player.championInstanceId);
    const dmg = 3 + (champ?.level ?? 0);
    promptNegateUnlessDamage(ctx, dmg, 'Suffocating Ash');
  },
  'tether-in-flames': (ctx) => {
    const player = ctx.state.players[ctx.controllerId];
    const champ = player?.field.find((c) => c.instanceId === player.championInstanceId);
    const dmg = 1 + (champ?.level ?? 0);
    promptNegateUnlessDamage(ctx, dmg, 'Tether in Flames');
  },
  'astral-seal': (ctx) => {
    executeImmediateNegate(ctx, { destination: 'banishment', sourceLabel: 'Astral Seal' });
  },
  'engulf': (ctx) => {
    executeImmediateNegate(ctx, {
      destination: 'graveyard',
      sourceLabel: 'Engulf',
      filter: (it) => !it.cardSnapshot?.types.includes('ATTACK'),
      filterLabelZh: '非攻擊牌',
    });
  },
  'incapacitate': (ctx) => {
    executeImmediateNegate(ctx, {
      destination: 'graveyard',
      sourceLabel: 'Incapacitate',
      filter: (it) => Boolean(it.cardSnapshot?.types.includes('ACTION')),
      filterLabelZh: '行動（Action）牌',
    });
  },
  'chains-of-absolution': (ctx) => {
    const player = ctx.state.players[ctx.controllerId];
    const champ = player?.field.find((c) => c.instanceId === player.championInstanceId);
    const highBonus = Boolean(
      player &&
        ctx.source &&
        matchesClassBonus(player, ctx.source) &&
        (champ?.level ?? 0) >= 7
    );
    const negated = executeImmediateNegate(ctx, {
      destination: highBonus ? 'banishment' : 'graveyard',
      sourceLabel: 'Chains of Absolution',
      filter: (it) => !it.cardSnapshot?.types.includes('ATTACK'),
      filterLabelZh: '非攻擊牌',
    });
    if (highBonus && negated?.cardSnapshot) {
      ctx.state.namedCardTaxes = [
        ...(ctx.state.namedCardTaxes ?? []),
        {
          cardName: negated.cardSnapshot.name,
          extraCost: 4,
          banishedCardInstanceId: negated.cardSnapshot.instanceId,
          affectedPlayerId: negated.controllerId,
          sourceName: 'Chains of Absolution',
        },
      ];
      ctx.addLog(
        `Chains of Absolution [Lv.7+]: cards named ${negated.cardSnapshot.name} cost (4) more while banished.`,
        `Chains of Absolution【職業+Lv.7+】：只要 ${negated.cardSnapshot.nameZh} 留在放逐區，其擁有者使用同名牌費用 +4！`,
        ctx.controllerId
      );
    }
  },
  'poised-occlusion': (ctx) => {
    executeImmediateNegate(ctx, { destination: 'memory', sourceLabel: 'Poised Occlusion' });
    const player = ctx.state.players[ctx.controllerId];
    if (player && ctx.source && matchesClassBonus(player, ctx.source)) {
      ctx.drawIntoMemory(ctx.controllerId, 1);
      ctx.addLog(
        'Poised Occlusion [Class Bonus]: drew 1 card into memory.',
        'Poised Occlusion【職業加成】：抽 1 張牌放入記憶區。',
        ctx.controllerId
      );
    }
  },
  'profane-bindings': (ctx) => {
    executeImmediateNegate(ctx, { destination: 'banishment', sourceLabel: 'Profane Bindings' });
  },
  'electrostatic-discharge': (ctx) => {
    const player = ctx.state.players[ctx.controllerId];
    if (!player) return;
    const xVal = player.banishment.filter((c) =>
      c.elements.some((e) => e.toUpperCase() === 'ARCANE')
    ).length;
    executeImmediateNegate(ctx, {
      destination: 'graveyard',
      sourceLabel: 'Electrostatic Discharge',
      filter: (it) => (it.cardSnapshot?.costReserve ?? 0) <= xVal,
      filterLabelZh: `儲備費用 ≤ ${xVal} 的卡牌`,
    });
    const champ = player.field.find((c) => c.instanceId === player.championInstanceId);
    if (champ && (champ.counters['empower'] ?? 0) > 0 && xVal > 0) {
      for (const pid of ctx.state.playerOrder) {
        if (pid === ctx.controllerId) continue;
        const oppChamp = ctx.state.players[pid]?.championInstanceId;
        if (oppChamp) ctx.dealDamage(oppChamp, xVal, 'Electrostatic Discharge');
      }
    }
  },
  'regal-expulsion': (ctx) => {
    executeImmediateNegate(ctx, {
      destination: 'materialDeck',
      sourceLabel: 'Regal Expulsion',
      allowMaterialize: true,
      filter: (it) => it.kind === 'MATERIALIZE',
      filterLabelZh: '從物質牌組發動的卡牌',
    });
  },
  'overpowering-defense': ({ state, controllerId, onNegated, addLog }) => {
    let count = 0;
    for (let i = state.stack.length - 1; i >= 0; i--) {
      const it = state.stack[i];
      if (it.controllerId !== controllerId && it.kind === 'CARD') {
        state.stack.splice(i, 1);
        const card = it.payload?.card as CardInstance | undefined;
        if (card) {
          card.zone = 'graveyard';
          state.players[it.controllerId]?.graveyard.push(card);
        }
        onNegated(controllerId, it.controllerId);
        count++;
      }
    }
    addLog(
      `Overpowering Defense negated ${count} opposing card activation(s).`,
      `Overpowering Defense 反擊了對手在堆疊上的 ${count} 張卡牌！`,
      controllerId
    );
  },
  'counter-interference': (ctx) => {
    const player = ctx.state.players[ctx.controllerId];
    const autoIds = new Set(
      (player?.field ?? [])
        .filter((u) => u.types.includes('ALLY') && u.subtypes.includes('AUTOMATON'))
        .map((u) => u.instanceId)
    );
    executeImmediateNegate(ctx, {
      destination: 'graveyard',
      sourceLabel: 'Counter Interference',
      allowTriggers: true,
      filter: (it) =>
        (it.kind === 'TRIGGER' || Boolean(it.cardSnapshot?.types.includes('ACTION'))) &&
        (autoIds.size === 0 || it.targetIds.some((t) => autoIds.has(t))),
      filterLabelZh: '指定你 Automaton 盟友的行動／觸發',
    });
    const powercells = (player?.field ?? []).filter((u) => u.slug === 'powercell' || /powercell/i.test(u.name));
    if (powercells.length > 0) {
      ctx.openCardSelect(
        ctx.controllerId,
        'sacrifice-powercell-draw',
        'Counter Interference',
        powercells,
        0,
        1
      );
    }
  },
  'slipstream-vault': ({ state, controllerId, stackItem, onNegated, addLog }) => {
    const tid = stackItem.targetIds[0];
    let negatedCnt = 0;
    if (tid) {
      for (let i = state.stack.length - 1; i >= 0; i--) {
        if (state.stack[i].targetIds.includes(tid)) {
          const [it] = state.stack.splice(i, 1);
          const card = it.payload?.card as CardInstance | undefined;
          if (card && it.kind === 'CARD') {
            card.zone = 'graveyard';
            state.players[it.controllerId]?.graveyard.push(card);
          }
          onNegated(controllerId, it.controllerId);
          negatedCnt++;
        }
      }
    }
    addLog(
      `Slipstream Vault made ally distant and negated ${negatedCnt} targeting activation(s).`,
      `Slipstream Vault 使目標盟友成為 Distant，並反擊了 ${negatedCnt} 個指定它的堆疊效果！`,
      controllerId
    );
  },
  'freeze-stiff': ({ state, controllerId, stackItem, restUnit, addLog }) => {
    const tid = stackItem.targetIds[0];
    if (tid) {
      restUnit(tid, true);
      if (state.combat && state.combat.attackerInstanceId === tid) {
        state.combat = null;
        state.phase = 'MAIN';
        addLog(
          'Freeze Stiff rested attacking ally, negated its attack, and ended the combat phase!',
          'Freeze Stiff 橫置了攻擊中的盟友，反擊了它的攻擊並結束戰鬥階段！',
          controllerId
        );
      }
    }
  },
  'stifling-trap': ({ state, controllerId, stackItem, dealDamage, onNegated, addLog }) => {
    const tid = stackItem.targetIds[0];
    if (tid) {
      dealDamage(tid, 2, 'Stifling Trap');
      let cnt = 0;
      for (let i = state.stack.length - 1; i >= 0; i--) {
        if (state.stack[i].kind === 'TRIGGER' && state.stack[i].sourceInstanceId === tid) {
          const [it] = state.stack.splice(i, 1);
          onNegated(controllerId, it.controllerId);
          cnt++;
        }
      }
      addLog(
        `Stifling Trap dealt 2 damage and negated ${cnt} On Enter trigger(s).`,
        `Stifling Trap 對目標盟友造成 2 點傷害，並反擊了 ${cnt} 個進場觸發！`,
        controllerId
      );
    }
  },
  'stifling-refutation': ({ state, controllerId, stackItem, onNegated, addLog }) => {
    const tid = stackItem.targetIds[0];
    let cnt = 0;
    for (let i = state.stack.length - 1; i >= 0; i--) {
      if (state.stack[i].kind === 'TRIGGER' && (!tid || state.stack[i].sourceInstanceId === tid)) {
        const [it] = state.stack.splice(i, 1);
        onNegated(controllerId, it.controllerId);
        cnt++;
      }
    }
    addLog(
      `Stifling Refutation negated ${cnt} On Enter trigger(s).`,
      `Stifling Refutation 反擊了 ${cnt} 個進場觸發！`,
      controllerId
    );
  },
  'stifling-aethercharge': ({ state, controllerId, stackItem, onNegated, addLog }) => {
    const tid = stackItem.targetIds[0];
    let cnt = 0;
    for (let i = state.stack.length - 1; i >= 0; i--) {
      if (state.stack[i].kind === 'TRIGGER' && (!tid || state.stack[i].sourceInstanceId === tid)) {
        const [it] = state.stack.splice(i, 1);
        onNegated(controllerId, it.controllerId);
        cnt++;
      }
    }
    addLog(
      `Stifling Aethercharge negated ${cnt} On Enter trigger(s).`,
      `Stifling Aethercharge 反擊了 ${cnt} 個進場觸發！`,
      controllerId
    );
  },
  'tributary-stifle': (ctx) => {
    promptNegateUnlessPay(ctx, {
      payCost: 4,
      destination: 'graveyard',
      sourceLabel: 'Tributary Stifle',
      allowTriggers: true,
      filter: (it) => it.kind === 'TRIGGER',
      filterLabelZh: '非勇者進場觸發',
    });
  },
  'arisanna-lucent-arbiter-ability': ({ state, controllerId, revealCards, onNegated, addLog }) => {
    const player = state.players[controllerId];
    if (!player || player.mainDeck.length === 0) return;
    const top = player.mainDeck[0];
    const topCost = top.costReserve ?? 0;
    revealCards(
      controllerId,
      'Arisanna, Lucent Arbiter',
      [top],
      `展示牌庫頂的 ${top.nameZh || top.name}（儲備費用 ${topCost}）！`
    );
    const targetItem = findNegatableStackItem(state, controllerId);
    if (targetItem && (targetItem.cardSnapshot?.costReserve ?? -1) === topCost) {
      const idx = state.stack.findIndex((s) => s.id === targetItem.id);
      if (idx >= 0) {
        state.stack.splice(idx, 1);
        const card = targetItem.payload?.card as CardInstance | undefined;
        if (card) {
          card.zone = 'graveyard';
          state.players[targetItem.controllerId]?.graveyard.push(card);
        }
        onNegated(controllerId, targetItem.controllerId);
        addLog(
          `Arisanna revealed ${top.name} (cost ${topCost}) matching ${targetItem.name} -> negated!`,
          `Arisanna 展示 ${top.nameZh}（費用 ${topCost}）與堆疊上的 ${targetItem.nameZh} 費用相同，成功反擊！`,
          controllerId
        );
      }
    } else {
      addLog(
        `Arisanna revealed ${top.name} (cost ${topCost}), did not match stack target reserve cost.`,
        `Arisanna 展示了 ${top.nameZh}（費用 ${topCost}），與堆疊目標費用不符，未反擊。`,
        controllerId
      );
    }
  },
  'enfeebling-orb-ability': ({ state, controllerId, openCardSelect, addLog }) => {
    const oppId = state.playerOrder.find((id) => id !== controllerId);
    const opp = oppId ? state.players[oppId] : undefined;
    if (!opp || opp.hand.length === 0) {
      addLog(
        'Enfeebling Orb resolved (opponent has no cards in hand).',
        'Enfeebling Orb 結算（對手手牌為空）。',
        controllerId
      );
      return;
    }
    if (opp.hand.length <= 2) {
      const count = opp.hand.length;
      while (opp.hand.length > 0) {
        const c = opp.hand.shift()!;
        c.zone = 'memory';
        opp.memory.push(c);
      }
      addLog(
        `Enfeebling Orb: ${opp.name} put all ${count} card(s) from hand into memory.`,
        `Enfeebling Orb：${opp.name} 將手牌全部 ${count} 張放入記憶區！`,
        oppId
      );
      return;
    }
    openCardSelect(
      oppId!,
      'enfeebling-orb-opp',
      'Enfeebling Orb（請選擇 2 張手牌放入記憶區）',
      opp.hand,
      2,
      2
    );
  },
  'return-to-the-archive': ({ state, controllerId, openCardSelect, addLog }) => {
    const player = state.players[controllerId];
    if (!player) return;
    const regalias = player.field.filter((c) => c.types.includes('REGALIA'));
    if (regalias.length === 0) {
      addLog(
        'Return to the Archive resolved (no regalia on field to sacrifice).',
        'Return to the Archive 結算（場上沒有可犧牲的王權 Regalia）。',
        controllerId
      );
      return;
    }
    openCardSelect(
      controllerId,
      'return-to-the-archive',
      'Return to the Archive（可犧牲 1 張王權以回復 2 血並抽 1 牌）',
      regalias,
      0,
      1
    );
  },
  'fracturize': ({ state, controllerId, stackItem, addLog }) => {
    const tid = stackItem.targetIds[0];
    if (!tid) {
      addLog('Fracturize resolved (no item or weapon targeted).', 'Fracturize 結算（未指定物品或武器目標）。', controllerId);
      return;
    }
    const target = state.playerOrder
      .flatMap((pid) => state.players[pid].field)
      .find((c) => c.instanceId === tid);
    if (!target || (!target.types.includes('ITEM') && !target.types.includes('WEAPON'))) {
      addLog('Fracturize: target is not an item or weapon.', 'Fracturize：目標不是物品或武器！', controllerId);
      return;
    }
    target.types = ['PHANTASIA'];
    target.subtypes = ['CLERIC', 'FRACTAL'];
    target.classes = ['CLERIC'];
    target.grantedReservable = true;
    target.effect = '**Reservable** *(While paying for a reserve cost, you may rest this object to pay for 1 of that cost.)*';
    target.effectZh = '【可儲備 (Reservable)】（已因 Fracturize 轉變為 Cleric Fractal 幻象並失去其他所有能力，支付儲備費用時可橫置抵扣 1 點費用。）';
    addLog(
      `Fracturize turned ${target.name} into a Cleric Fractal Phantasia with Reservable (lost all other abilities).`,
      `Fracturize 將 ${target.nameZh} 轉變為具有【Reservable】的 Cleric Fractal 幻象，並失去所有其他能力！`,
      controllerId
    );
  },
  'jianyu-fates-premonition': ({ source, controllerId, openNameCard }) => {
    openNameCard(
      controllerId,
      'jianyu-fates-premonition',
      source?.instanceId ?? '',
      "Jianyu, Fate's Premonition",
      '【進場時宣告牌名】請選擇一個牌名（與該名稱相同的牌，其啟動費用增加 2 + 你場上的幻象數量）：'
    );
  },
  'stifling-gyre': ({ source, controllerId, drawIntoMemory, openNameCard, addLog }) => {
    drawIntoMemory(controllerId, 1);
    addLog(
      'Stifling Gyre [On Enter]: drew 1 card into memory.',
      'Stifling Gyre【進場時】：抽 1 張牌放入記憶區。',
      controllerId
    );
    openNameCard(
      controllerId,
      'stifling-gyre',
      source?.instanceId ?? '',
      'Stifling Gyre',
      '【進場時宣告盟友牌名】請選擇一個盟友（Ally）牌名（每當同名盟友進場觸發異能時，除非其控制者支付 4，否則反擊該觸發）：',
      'ALLY'
    );
  },
  'kingdoms-divide': ({ source, controllerId, openNameCard }) => {
    openNameCard(
      controllerId,
      'kingdoms-divide',
      source?.instanceId ?? '',
      "Kingdom's Divide",
      '【宣告牌名】請選擇一個牌名（直到你下個回合開始，同名牌啟動費用 +2）：'
    );
  },
  'crimson-prescience': ({ source, controllerId, openNameCard }) => {
    openNameCard(
      controllerId,
      'crimson-prescience',
      source?.instanceId ?? '',
      'Crimson Prescience',
      '【宣告牌名】請選擇一個牌名（直到回合結束，防止所有該名稱來源對你英雄造成的傷害）：'
    );
  },
  'zhang-jiao-way-of-peace': ({ state, controllerId, drawCards, healUnit, openDeckView, addLog }) => {
    const player = state.players[controllerId];
    if (!player) return;
    const memCnt = player.memory.length;
    if (memCnt === 0) {
      drawCards(controllerId, 2);
      addLog(
        `Zhang Jiao, Way of Peace (0 cards in memory): drew 2 cards.`,
        `Zhang Jiao, Way of Peace【進場時】記憶區 0 張 → 抽 2 張牌！`,
        controllerId
      );
    } else if (memCnt >= 1 && memCnt <= 3) {
      if (player.championInstanceId) healUnit(player.championInstanceId, 4);
      addLog(
        `Zhang Jiao, Way of Peace (${memCnt} cards in memory, 1-3): Recover 4.`,
        `Zhang Jiao, Way of Peace【進場時】記憶區 ${memCnt} 張（1~3 張）→ 回復 4 點生命（Recover 4）！`,
        controllerId
      );
    } else if (memCnt >= 4 && memCnt <= 6) {
      openDeckView(controllerId, 4, 'GLIMPSE', 'Zhang Jiao, Way of Peace', 0);
      addLog(
        `Zhang Jiao, Way of Peace (${memCnt} cards in memory, 4-6): Glimpse 4.`,
        `Zhang Jiao, Way of Peace【進場時】記憶區 ${memCnt} 張（4~6 張）→ 窺視 4（Glimpse 4）！`,
        controllerId
      );
    } else {
      for (const pid of state.playerOrder) {
        if (pid === controllerId) continue;
        const opp = state.players[pid];
        if (opp && opp.memory.length > 0) {
          const randIdx = Math.floor(Math.random() * opp.memory.length);
          const [disc] = opp.memory.splice(randIdx, 1);
          disc.zone = 'graveyard';
          opp.graveyard.push(disc);
          addLog(
            `Zhang Jiao, Way of Peace (${memCnt} cards in memory, 7+): ${opp.name} discarded ${disc.name} at random from memory!`,
            `Zhang Jiao, Way of Peace【進場時】記憶區 ${memCnt} 張（7 張以上）→ ${opp.name} 從記憶區隨機棄掉了 ${disc.nameZh}！`,
            pid
          );
        }
      }
    }
  },
  'crystalline-mirror': ({ controllerId, addLog }) => {
    // Only triggers when a PHANTASIA enters under your control (handled by triggerOnObjectEntered); On Enter does nothing!
    addLog(
      'Crystalline Mirror entered the field (triggers Glimpse 1 whenever a Phantasia enters under your control).',
      'Crystalline Mirror 進入戰場（每當幻象在你的控制下進場時觸發 Glimpse 1）。',
      controllerId
    );
  },
  'fatestone-of-heaven-ability': ({ state, source, controllerId, revealCards, transformCard, addLog }) => {
    const player = state.players[controllerId];
    if (!player) return;
    const luxemCount = player.memory.filter((c) =>
      c.elements.some((e) => e.toUpperCase() === 'LUXEM')
    ).length;
    revealCards(
      controllerId,
      'Fatestone of Heaven',
      player.memory,
      `展示記憶區全部 ${player.memory.length} 張牌，其中有 ${luxemCount} 張 LUXEM 屬性牌${
        luxemCount >= 3 ? '（達 3 張以上 → 轉化翻面！）' : '（未達 3 張，未轉化）'
      }`
    );
    if (luxemCount >= 3 && source) {
      transformCard(source.instanceId);
    } else {
      addLog(
        `Fatestone of Heaven revealed ${luxemCount} luxem cards (need 3+ to transform).`,
        `Fatestone of Heaven 展示記憶區（${luxemCount} 張 LUXEM，未達 3 張）。`,
        controllerId
      );
    }
  },
  'innervate-agility': ({ controllerId, openChoice }) => {
    openChoice(
      controllerId,
      'innervate-agility-choice',
      'Innervate Agility',
      '請選擇你的場上所有單位本回合獲得哪一項關鍵字：',
      [
        { id: 'stealth', label: '潛行 (Stealth) 直到回合結束' },
        { id: 'spellshroud', label: '法術護罩 (Spellshroud) 直到回合結束' },
      ]
    );
  },
  'innervate-fury': ({ state, controllerId, buffUnit, addLog }) => {
    const player = state.players[controllerId];
    if (!player) return;
    for (const u of player.field) {
      if (u.types.includes('CHAMPION') || u.types.includes('ALLY')) {
        buffUnit(u.instanceId, 2, 0);
      }
    }
    addLog(
      'Innervate Fury: units you control gain +2 power until end of turn.',
      'Innervate Fury：你控制的所有單位本回合獲得 +2 攻擊力！',
      controllerId
    );
  },
  'innervate-knowledge': ({ controllerId, drawCards, addLog }) => {
    drawCards(controllerId, 2);
    addLog('Innervate Knowledge: drew 2 cards.', 'Innervate Knowledge：抽了 2 張牌！', controllerId);
  },
  'creative-shock': ({ state, source, controllerId, stackItem, drawCards, dealDamage, addLog }) => {
    const player = state.players[controllerId];
    if (!player) return;
    drawCards(controllerId, 2);
    let discardedFire = false;
    if (player.hand.length > 0) {
      // Prefer discarding a FIRE card if Class Bonus matches, otherwise discard lowest-value card
      const hasCB = source ? matchesClassBonus(player, source) : false;
      let discIdx = hasCB
        ? player.hand.findIndex((c) => c.elements.some((e) => e.toUpperCase() === 'FIRE'))
        : -1;
      if (discIdx < 0) discIdx = 0;
      const [disc] = player.hand.splice(discIdx, 1);
      disc.zone = 'graveyard';
      player.graveyard.push(disc);
      discardedFire = disc.elements.some((e) => e.toUpperCase() === 'FIRE');
      addLog(
        `Creative Shock: drew 2 cards and discarded ${disc.name}.`,
        `Creative Shock：抽 2 張牌並棄掉 ${disc.nameZh}。`,
        controllerId
      );
      if (hasCB && discardedFire) {
        const oppId = state.playerOrder.find((id) => id !== controllerId);
        const tgtId = stackItem.targetIds[0] ?? (oppId ? state.players[oppId]?.championInstanceId : null);
        if (tgtId) {
          dealDamage(tgtId, 2, 'Creative Shock');
          addLog(
            'Creative Shock [Class Bonus]: discarded fire card -> dealt 2 damage!',
            'Creative Shock【職業加成】：棄掉火屬性牌，額外造成 2 點傷害！',
            controllerId
          );
        }
      }
    }
  },
  'geldus-terror-of-dorumegia': ({ state, source, controllerId, openChoice }) => {
    const player = state.players[controllerId];
    if (!player || !source || !matchesClassBonus(player, source)) return;
    openChoice(
      controllerId,
      'geldus-choice',
      'Geldus, Terror of Dorumegia',
      '【職業加成】【進場時】選擇 Geldus 直到你下個回合開始獲得哪一項關鍵字：',
      [
        { id: 'spellshroud', label: '法術護罩 (Spellshroud)' },
        { id: 'taunt', label: '嘲諷 (Taunt)' },
      ],
      { sourceInstanceId: source.instanceId }
    );
  },
  'avatar-of-byakko-ability': ({ state, controllerId, onObjectEntered, addLog }) => {
    const player = state.players[controllerId];
    if (!player) return;
    const champ = player.field.find((c) => c.instanceId === player.championInstanceId);
    if (champ && /Guo Jia/i.test(champ.name)) {
      champ.counters['quest'] = (champ.counters['quest'] ?? 0) + 2;
      addLog(
        'Avatar of Byakko: put 2 quest counters on your champion.',
        'Avatar of Byakko：在勇者身上放置了 2 個 quest 指示物！',
        controllerId
      );
      const fromMatIdx = player.materialDeck.findIndex((c) => c.slug === 'fabled-emerald-fatestone');
      if (fromMatIdx >= 0) {
        const [fe] = player.materialDeck.splice(fromMatIdx, 1);
        fe.zone = 'field';
        player.field.push(fe);
        addLog('Avatar of Byakko put Fabled Emerald Fatestone onto the field!', 'Avatar of Byakko 將物質牌組中的 Fabled Emerald Fatestone 放到場上！', controllerId);
        onObjectEntered(controllerId, fe);
      } else {
        const fromBanIdx = player.banishment.findIndex((c) => c.slug === 'fabled-emerald-fatestone');
        if (fromBanIdx >= 0) {
          const [fe] = player.banishment.splice(fromBanIdx, 1);
          fe.zone = 'field';
          player.field.push(fe);
          addLog('Avatar of Byakko put Fabled Emerald Fatestone from banishment onto the field!', 'Avatar of Byakko 將放逐區中的 Fabled Emerald Fatestone 放到場上！', controllerId);
          onObjectEntered(controllerId, fe);
        }
      }
    }
  },
  'feu-awakening': ({ state, controllerId, drawCards, addLog }) => {
    const player = state.players[controllerId];
    if (!player) return;
    const champ = player.field.find((c) => c.instanceId === player.championInstanceId);
    if (champ && /Ciel/i.test(champ.name)) {
      const discarded = player.hand.length + player.memory.length;
      while (player.hand.length > 0) {
        const c = player.hand.pop()!;
        c.zone = 'graveyard';
        player.graveyard.push(c);
      }
      while (player.memory.length > 0) {
        const c = player.memory.pop()!;
        c.zone = 'graveyard';
        player.graveyard.push(c);
      }
      const drawAmt = Math.min(5, Math.max(3, discarded));
      drawCards(controllerId, drawAmt);
      addLog(
        `Feu Awakening (Ciel Bonus): discarded ${discarded} card(s) from hand/memory and drew ${drawAmt}.`,
        `Feu Awakening（希爾加成）：棄置手牌與記憶區共 ${discarded} 張牌並抽 ${drawAmt} 張牌！`,
        controllerId
      );
    }
  },
  'auspicious-manifestation': ({ state, controllerId, stackItem, addLog }) => {
    const player = state.players[controllerId];
    if (!player) return;
    const champ = player.field.find((c) => c.instanceId === player.championInstanceId);
    if (!champ || !/Guo Jia/i.test(champ.name)) return;
    const target =
      (stackItem.targetIds[0] ? player.field.find((c) => c.instanceId === stackItem.targetIds[0]) : undefined) ??
      player.field.find((c) => c.types.includes('ALLY') && c.subtypes.includes('SHENJU'));
    if (target) {
      const idx = player.field.findIndex((c) => c.instanceId === target.instanceId);
      if (idx >= 0) {
        player.field.splice(idx, 1);
        target.zone = 'banishment';
        target.returnAtNextEndPhase = true;
        player.banishment.push(target);
        addLog(
          `Auspicious Manifestation: banished Shenju ${target.name}; returns transformed at next End Phase!`,
          `Auspicious Manifestation（郭嘉加成）：放逐神獸 ${target.nameZh}，將於下個結束階段開始時轉化返回戰場！`,
          controllerId
        );
      }
    }
  },
  'regal-inquisition': ({ state, controllerId, revealCards, addLog }) => {
    const oppId = state.playerOrder.find((id) => id !== controllerId);
    const opp = oppId ? state.players[oppId] : undefined;
    if (!opp) return;
    // Official text: "Look at target opponent's hand and memory" (private look, NOT public Reveal!).
    // Only the replacement card drawn from top of opponent's deck is publicly revealed ("that opponent reveals the top card of their deck").
    const pick = opp.hand[0] ?? opp.memory[0];
    if (pick) {
      const z = opp.hand.includes(pick) ? 'hand' : 'memory';
      const idx = opp[z].indexOf(pick);
      if (idx >= 0) {
        opp[z].splice(idx, 1);
        pick.zone = 'graveyard';
        opp.graveyard.push(pick);
        if (opp.mainDeck.length > 0) {
          const top = opp.mainDeck.shift()!;
          top.zone = 'hand';
          opp.hand.push(top);
          revealCards(opp.id, 'Regal Inquisition', [top], `因 Regal Inquisition 棄牌，對手展示牌庫頂 ${top.nameZh} 並加入手牌`);
        }
        addLog(
          `Regal Inquisition: discarded ${pick.name} from opponent's ${z}; opponent revealed top card into hand.`,
          `Regal Inquisition：從對手${z === 'hand' ? '手牌' : '記憶區'}棄置 ${pick.nameZh}，對手展示牌庫頂牌加入手牌！`,
          controllerId
        );
      }
    }
  },
  'lost-promises': ({ state, controllerId, addPreventDamage, drawCards, addLog }) => {
    const player = state.players[controllerId];
    if (!player || !player.championInstanceId) return;
    const champ = player.field.find((c) => c.instanceId === player.championInstanceId);
    if (champ && /Alice/i.test(champ.name)) {
      addPreventDamage(champ.instanceId, 4);
      drawCards(controllerId, 1);
      addLog(
        'Lost Promises (Alice Bonus): prevented up to 4 damage to Alice and drew 1 card.',
        'Lost Promises（愛麗絲加成）：防止接下來 4 點傷害並抽 1 張牌！',
        controllerId
      );
    }
  },
  'ignis-deus': ({ state, controllerId, levelUpChampion, addLog }) => {
    const player = state.players[controllerId];
    if (!player) return;
    const champ = player.field.find((c) => c.instanceId === player.championInstanceId);
    if (champ && (champ.level ?? 0) === 0 && levelUpChampion(controllerId)) {
      addLog(
        'Ignis Deus: materialized Lv.1 Champion from Material Deck!',
        'Ignis Deus：直接從物質牌組實體化 Lv.1 勇者！',
        controllerId
      );
    }
  },
  'seiryuus-command': ({ state, controllerId, stackItem, addLog }) => {
    const player = state.players[controllerId];
    if (!player) return;
    const targetId = stackItem.targetIds[0];
    const target =
      (targetId
        ? state.playerOrder.flatMap((pid) => state.players[pid].field).find((u) => u.instanceId === targetId)
        : undefined) ??
      player.field.find((u) => u.types.includes('ALLY') && u.subtypes.includes('BEAST'));
    if (!target) {
      addLog(
        "Seiryuu's Command resolved (no Beast target on field).",
        "Seiryuu's Command 結算（場上沒有符合條件的 Beast 目標）。",
        controllerId
      );
      return;
    }
    target.doubleOnAttackUntilTurn = state.turnNumber;
    target.onAttackExtraTriggers = (target.onAttackExtraTriggers ?? 0) + 1;
    const totalTriggers = 1 + target.onAttackExtraTriggers;
    addLog(
      `Seiryuu's Command: until end of turn, whenever ${target.name} attacks, trigger all of its On Attack abilities ${totalTriggers} times!`,
      `Seiryuu's Command：直到本回合結束，每當「${target.nameZh}」攻擊時，觸發其全部【攻擊時】異能 ${totalTriggers} 次！`,
      controllerId
    );
  },
  'deflecting-advantage': ({ state, controllerId, stackItem, addPreventDamage, addLog }) => {
    const player = state.players[controllerId];
    if (!player) return;
    const champ = player.field.find((c) => c.instanceId === player.championInstanceId);
    const preventAmt = champ ? Math.floor((champ.damage ?? 0) / 3) : 0;
    const tid = stackItem.targetIds[0] ?? player.championInstanceId;
    if (tid && preventAmt > 0) {
      addPreventDamage(tid, preventAmt);
    }
    if (champ && /Jin/i.test(champ.name)) {
      const polearm = player.field.find(
        (u) => u.types.includes('WEAPON') && (u.subtypes.includes('POLEARM') || /polearm|spear|halberd|huaji|lance/i.test(u.name))
      );
      if (polearm) {
        polearm.counters['durability'] = (polearm.counters['durability'] ?? polearm.durability ?? 0) + 1;
        const cleanEff = stripMarkdown(polearm.effect ?? '');
        for (const m of cleanEff.matchAll(/On Enter\s*:\s*([^\n]+)/gi)) {
          const fakeCtx: EffectContext = {
            state,
            source: polearm,
            stackItem: { ...stackItem, sourceInstanceId: polearm.instanceId, slug: polearm.slug, name: polearm.name, nameZh: polearm.nameZh },
            controllerId,
            drawCards: () => {},
            drawIntoMemory: () => {},
            dealDamage: () => {},
            buffUnit: () => {},
            healUnit: () => {},
            addPreventDamage,
            grantMaterialize: () => {},
            openDeckView: () => {},
            openCardSelect: () => {},
            openChoice: () => {},
            openNameCard: () => {},
            revealCards: () => {},
            onNegated: () => {},
            onObjectEntered: () => {},
            banishFromMemory: () => [],
            levelUpChampion: () => false,
            delevelChampion: () => false,
            transformCard: () => false,
            restUnit: () => {},
            destroyOrBanish: () => {},
            addLog,
          };
          resolveEffectClause(m[1], fakeCtx);
        }
        addLog(
          `Deflecting Advantage (Jin Bonus): re-triggered On Enter of ${polearm.name} and added 1 durability counter!`,
          `Deflecting Advantage（Jin 加成）：重新觸發 ${polearm.nameZh} 的所有進場異能並放置 1 個耐久度指示物！`,
          controllerId
        );
      }
    }
  },
};

function findNegatableStackItem(
  state: GameState,
  controllerId: string,
  opts?: {
    allowTriggers?: boolean;
    allowMaterialize?: boolean;
    filter?: (it: StackItem) => boolean;
  }
): StackItem | undefined {
  return [...state.stack].reverse().find((it) => {
    if (it.controllerId === controllerId) return false;
    const okKind =
      it.kind === 'CARD' ||
      (opts?.allowTriggers && it.kind === 'TRIGGER') ||
      (opts?.allowMaterialize && it.kind === 'MATERIALIZE');
    if (!okKind) return false;
    if (opts?.filter && !opts.filter(it)) return false;
    return true;
  });
}

function promptNegateUnlessPay(
  ctx: EffectContext,
  opts: {
    payCost: number;
    destination: 'graveyard' | 'banishment' | 'memory' | 'materialDeck';
    sourceLabel: string;
    costReasonZh?: string;
    allowTriggers?: boolean;
    filter?: (it: StackItem) => boolean;
    filterLabelZh?: string;
    glimpseOnNegate?: number;
  }
): boolean {
  const { state, controllerId, openChoice, addLog } = ctx;
  const targetItem = findNegatableStackItem(state, controllerId, {
    allowTriggers: opts.allowTriggers,
    filter: opts.filter,
  });
  if (!targetItem) {
    addLog(
      `${opts.sourceLabel} resolved (no matching opposing activation on stack).`,
      `${opts.sourceLabel} 結算（堆疊上無符合條件${opts.filterLabelZh ? `「${opts.filterLabelZh}」` : ''}的對手效果可反擊）。`,
      controllerId
    );
    return false;
  }
  const targetPlayer = state.players[targetItem.controllerId];
  const awakeReservables = (targetPlayer?.field ?? []).filter(
    (f) => !f.rested && hasEffectiveReservable(targetPlayer, f)
  );
  const maxPayable = (targetPlayer?.hand.length ?? 0) + awakeReservables.length;
  const canPay = maxPayable >= opts.payCost;
  const destLabelZh =
    opts.destination === 'banishment'
      ? '反擊並放逐'
      : opts.destination === 'memory'
        ? '反擊並放回記憶區'
        : '反擊送入墓地';

  const reasonLine = opts.costReasonZh ? `\n（${opts.costReasonZh}）` : '';
  const payHint =
    opts.payCost === 0
      ? '目前需求費用為 (0)，可直接免付費保住此牌！'
      : canPay
        ? `目前可支付資源：手牌 ${targetPlayer.hand.length} 張${awakeReservables.length > 0 ? ` + 可橫置 Reservable ${awakeReservables.length} 張` : ''}。是否支付 (${opts.payCost}) 以保住此牌？`
        : `目前手牌＋Reservable 僅有 ${maxPayable} 點，不足以支付 (${opts.payCost})！`;

  openChoice(
    targetItem.controllerId,
    'negate-pay-unless',
    `${opts.sourceLabel}（需要支付 (${opts.payCost})）`,
    `對手使用了 ${opts.sourceLabel} 試圖反擊你的「${targetItem.nameZh || targetItem.name}」！${reasonLine}\n${payHint}`,
    [
      ...(canPay
        ? [
            {
              id: 'pay',
              label:
                opts.payCost === 0
                  ? '支付 (0)（我的牌不被反擊）'
                  : `支付 (${opts.payCost})（選擇手牌／橫置 Reservable 支付，不被反擊）`,
            },
          ]
        : []),
      { id: 'negate', label: `不支付 (${opts.payCost})（我的牌被${destLabelZh}）` },
    ],
    {
      targetStackId: targetItem.id,
      casterId: controllerId,
      payCost: opts.payCost,
      destination: opts.destination,
      sourceLabel: opts.sourceLabel,
      glimpseOnNegate: opts.glimpseOnNegate ?? 0,
    }
  );
  return true;
}

function promptNegateUnlessDamage(ctx: EffectContext, dmg: number, sourceLabel: string): boolean {
  const { state, controllerId, openChoice, addLog } = ctx;
  const targetItem = findNegatableStackItem(state, controllerId);
  if (!targetItem) {
    addLog(
      `${sourceLabel} resolved (no opposing card activation on stack).`,
      `${sourceLabel} 結算（堆疊上無對手的卡牌使用可反擊）。`,
      controllerId
    );
    return false;
  }
  openChoice(
    targetItem.controllerId,
    'negate-damage-unless',
    `${sourceLabel}（反擊或承受 ${dmg} 點傷害）`,
    `對手使用了 ${sourceLabel} 試圖反擊你的「${targetItem.nameZh || targetItem.name}」！\n是否讓你的英雄承受 ${dmg} 點不可防止傷害以保住此牌？`,
    [
      { id: 'take_damage', label: `讓英雄承受 ${dmg} 點不可防止傷害（我的牌不被反擊）` },
      { id: 'negate', label: '不承受傷害（我的牌被反擊）' },
    ],
    {
      targetStackId: targetItem.id,
      casterId: controllerId,
      damage: dmg,
      sourceLabel,
    }
  );
  return true;
}

function executeImmediateNegate(
  ctx: EffectContext,
  opts: {
    destination: 'graveyard' | 'banishment' | 'memory' | 'materialDeck';
    sourceLabel: string;
    allowTriggers?: boolean;
    allowMaterialize?: boolean;
    filter?: (it: StackItem) => boolean;
    filterLabelZh?: string;
  }
): StackItem | null {
  const { state, controllerId, onNegated, addLog } = ctx;
  const targetItem = findNegatableStackItem(state, controllerId, {
    allowTriggers: opts.allowTriggers,
    allowMaterialize: opts.allowMaterialize,
    filter: opts.filter,
  });
  if (!targetItem) {
    addLog(
      `${opts.sourceLabel} resolved (no matching stack target to negate).`,
      `${opts.sourceLabel} 結算（堆疊上無符合條件${opts.filterLabelZh ? `「${opts.filterLabelZh}」` : ''}的目標可反擊）。`,
      controllerId
    );
    return null;
  }
  const idx = state.stack.findIndex((s) => s.id === targetItem.id);
  if (idx >= 0) {
    state.stack.splice(idx, 1);
    const owner = state.players[targetItem.controllerId];
    const card = targetItem.payload?.card as CardInstance | undefined;
    if (owner && card && (targetItem.kind === 'CARD' || targetItem.kind === 'MATERIALIZE')) {
      card.zone = opts.destination;
      owner[opts.destination].push(card);
    }
    onNegated(controllerId, targetItem.controllerId);
    const destZh =
      opts.destination === 'banishment'
        ? '並放逐'
        : opts.destination === 'memory'
          ? '並放入記憶區'
          : opts.destination === 'materialDeck'
            ? '並放回物質牌組'
            : '';
    addLog(
      `${opts.sourceLabel} negated ${targetItem.name}!`,
      `${opts.sourceLabel} 反擊${destZh}了 ${targetItem.nameZh}！`,
      controllerId
    );
    return targetItem;
  }
  return null;
}

function matchRangeLabel(label: string, val: number): boolean {
  const s = label.trim().toLowerCase();
  const rangeM = s.match(/^(\d+)\s+to\s+(\d+)$/);
  if (rangeM) return val >= parseInt(rangeM[1], 10) && val <= parseInt(rangeM[2], 10);
  const orMoreM = s.match(/^(\d+)\s+or\s+more$/);
  if (orMoreM) return val >= parseInt(orMoreM[1], 10);
  const orLessM = s.match(/^(\d+)\s+or\s+less$/);
  if (orLessM) return val <= parseInt(orLessM[1], 10);
  const listNums = s.match(/\d+/g);
  if (listNums && /^[\d,\s]+(?:or\s+\d+)?$/.test(s)) {
    return listNums.map((n) => parseInt(n, 10)).includes(val);
  }
  return false;
}

function resolveDependingOnBlock(fullText: string, ctx: EffectContext): boolean {
  const depIdx = fullText.search(/Depending on [^\n]+/i);
  if (depIdx < 0) return false;
  const sub = fullText.slice(depIdx);
  const lines = sub.split(/\n+/).map((l) => l.trim()).filter(Boolean);
  const header = lines[0];
  const bullets = lines.slice(1).filter((l) => /^[•\-*]/.test(l));
  if (bullets.length === 0) return false;

  const { state, controllerId, stackItem } = ctx;
  const player = state.players[controllerId];
  if (!player) return false;

  let value: number | null = null;
  let valueDescZh = '';

  if (/amount of cards in your memory/i.test(header)) {
    value = player.memory.length;
    valueDescZh = `記憶區張數 = ${value}`;
  } else if (/amount of damage counters on your champion/i.test(header)) {
    const champ = player.field.find((c) => c.instanceId === player.championInstanceId);
    value = champ?.damage ?? 0;
    valueDescZh = `勇者傷害指示物 = ${value}`;
  } else if (/total reserve cost of Suited objects you control/i.test(header)) {
    value = player.field
      .filter((u) => u.subtypes.includes('SUITED') || /\bSuited\b/i.test(u.name))
      .reduce((acc, u) => acc + (u.costReserve ?? 0), 0);
    valueDescZh = `場上 Suited 物件總儲備費用 = ${value}`;
  } else if (/D6/i.test(header)) {
    const diceCount = (header.match(/D6/gi) ?? []).length;
    const rolls: number[] = [];
    for (let i = 0; i < diceCount; i++) rolls.push(Math.floor(Math.random() * 6) + 1);
    value = rolls.reduce((a, b) => a + b, 0);
    valueDescZh = `擲骰（${rolls.join(' + ')}）= ${value}`;
  }

  if (value === null) return false;

  const matched = bullets.find((b) => {
    const m = b.match(/^[•\-*]\s*([^—–-]+)[—–-]\s*(.+)$/);
    return m ? matchRangeLabel(m[1], value!) : false;
  });

  if (!matched) {
    ctx.addLog(
      `${stackItem.name} (${valueDescZh}): no matching branch.`,
      `${stackItem.nameZh}（${valueDescZh}）：未符合任何區間條件。`,
      controllerId
    );
    return true;
  }

  const m = matched.match(/^[•\-*]\s*([^—–-]+)[—–-]\s*(.+)$/);
  if (!m) return true;
  const branchText = m[2].trim();
  ctx.addLog(
    `${stackItem.name} (${valueDescZh}) -> matched "${m[1].trim()}": ${branchText}`,
    `${stackItem.nameZh}（${valueDescZh}）→ 觸發條件「${m[1].trim()}」：${branchText}`,
    controllerId
  );
  if (/nothing happens/i.test(branchText)) return true;
  resolveEffectClause(branchText, ctx);
  return true;
}

function resolveModalChooseBlock(fullText: string, ctx: EffectContext): boolean {
  const chooseMatch = fullText.match(/Choose (one|one or both|two)(?:\.\s*If CARDNAME is imbued,\s*choose two instead)?\s*[—:-]/i);
  if (!chooseMatch) return false;
  const startIdx = fullText.indexOf(chooseMatch[0]);
  const lines = fullText.slice(startIdx).split(/\n+/).map((l) => l.trim()).filter(Boolean);
  const bullets = lines.slice(1).filter((l) => /^[•\-*]/.test(l)).map((l) => l.replace(/^[•\-*]\s*/, '').trim());
  if (bullets.length < 2) return false;

  const isImbued = Boolean(ctx.source?.imbued);
  const chooseTwo =
    /choose one or both/i.test(chooseMatch[0]) ||
    (/imbued/i.test(chooseMatch[0]) && isImbued);

  const options: Array<{ id: string; label: string }> = bullets.map((b, idx) => ({
    id: `b_${idx}`,
    label: `選項 ${idx + 1}：${b}`,
  }));
  if (chooseTwo && bullets.length === 2) {
    options.push({ id: 'b_0_1', label: '兩者皆選（同時執行選項 1 與選項 2）' });
  } else if (chooseTwo && bullets.length >= 3) {
    for (let i = 0; i < bullets.length; i++) {
      for (let j = i + 1; j < bullets.length; j++) {
        options.push({
          id: `b_${i}_${j}`,
          label: `【已灌注二選二】選項 ${i + 1} ＋ 選項 ${j + 1}`,
        });
      }
    }
  }

  ctx.openChoice(
    ctx.controllerId,
    'modal-bullets',
    ctx.stackItem.nameZh || ctx.stackItem.name,
    `請選擇 ${ctx.stackItem.nameZh || ctx.stackItem.name} 要執行的效果${isImbued ? '（已灌注 Imbued，可選兩項！）' : ''}：`,
    options,
    {
      bullets,
      sourceInstanceId: ctx.source?.instanceId,
      targetIds: ctx.stackItem.targetIds,
    }
  );
  return true;
}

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
  let clause = stripMarkdown(rawClause);
  if (ctx.source?.name) {
    const escName = ctx.source.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    clause = clause.replace(new RegExp(escName, 'g'), 'CARDNAME');
  }
  let resolvedAny = false;
  const { state, controllerId, stackItem } = ctx;
  const opponentId = state.playerOrder.find((id) => id !== controllerId);

  // 0. Optional "You may ..." choice prompt (supports leading "You may..." AND "Sentence 1. Then you may...")
  const strippedYouMay = clause
    .trim()
    .replace(/^(?:\[[^\]]+\]\s*)*(?:On Enter|On Attack|On Death|On Leave|On Foster)\s*:\s*/i, '')
    .trim();
  if (!skipYouMay) {
    // Check "Sentence 1. Then you may ..."
    const thenMayMatch = strippedYouMay.match(/^([^.]+\.)\s*(?:Then\s+)?(you may [\s\S]+)$/i);
    if (thenMayMatch && !/^you may /i.test(thenMayMatch[1])) {
      resolveEffectClause(thenMayMatch[1], ctx, true);
      const mayPart = thenMayMatch[2].trim();
      ctx.openChoice(
        controllerId,
        'you-may-clause',
        stackItem.nameZh || stackItem.name,
        `【可選效果】是否執行 ${stackItem.nameZh || stackItem.name} 的可選效果？\n${mayPart}`,
        [
          { id: 'yes', label: '是，執行此效果' },
          { id: 'no', label: '否，不執行' },
        ],
        {
          clause: mayPart,
          sourceInstanceId: ctx.source?.instanceId,
          targetIds: stackItem.targetIds,
        }
      );
      return true;
    }
    if (/^You may /i.test(strippedYouMay)) {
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
  }

  // 0a-brew. Handle "If CARDNAME was brewed, <clause>" (Official Keyword #25: Brew)
  const brewedCond = strippedYouMay.match(/^If (?:CARDNAME|this card|it) was brewed,\s*([\s\S]+)$/i);
  if (brewedCond) {
    if (ctx.source?.wasBrewed) {
      return resolveEffectClause(brewedCond[1].trim(), ctx, skipYouMay);
    }
    ctx.addLog(
      `${stackItem.name}: not brewed -> skipped brewed bonus.`,
      `${stackItem.nameZh}：非透過 Brew 釀造施放，略過釀造額外效果。`,
      controllerId
    );
    return true;
  }

  // 0a-cascade. Handle Cascade bullet blocks inside abilities / triggers / On Enter
  if (/\bCascade\s*[—:-]/i.test(clause)) {
    if (resolveCascadeBlock(clause, ctx)) return true;
  }

  // 0b. When executing an accepted "You may <cost>. If you do / When you do, <reward>."
  const costRewardMatch = strippedYouMay.match(
    /^You may ([^.]+)\.\s*(?:If you do|When you do),\s*([\s\S]+)$/i
  );
  if (skipYouMay && costRewardMatch) {
    const costAction = costRewardMatch[1].trim();
    const rewardAction = costRewardMatch[2].trim();
    const player = state.players[controllerId];
    let paidCost = false;
    if (player) {
      if (/^sacrifice CARDNAME$/i.test(costAction) && ctx.source) {
        ctx.destroyOrBanish(ctx.source.instanceId, 'graveyard');
        paidCost = true;
      } else if (/^banish CARDNAME$/i.test(costAction) && ctx.source) {
        ctx.destroyOrBanish(ctx.source.instanceId, 'banishment');
        paidCost = true;
      } else if (/^rest CARDNAME$/i.test(costAction) && ctx.source && !ctx.source.rested) {
        ctx.restUnit(ctx.source.instanceId, true);
        paidCost = true;
      } else if (/^sacrifice (?:a|an) (\w+)/i.test(costAction)) {
        const typeStr = costAction.match(/^sacrifice (?:a|an) (\w+)/i)![1].toUpperCase();
        const sac = player.field.find(
          (u) =>
            u.types.includes(typeStr) ||
            u.subtypes.includes(typeStr) ||
            u.name.toUpperCase().includes(typeStr)
        );
        if (sac) {
          ctx.destroyOrBanish(sac.instanceId, 'graveyard');
          paidCost = true;
        }
      } else if (/^pay \((\d+)\)/i.test(costAction)) {
        const amt = parseInt(costAction.match(/^pay \((\d+)\)/i)![1], 10);
        if (player.hand.length >= amt) {
          for (let i = 0; i < amt; i++) {
            const c = player.hand.shift()!;
            c.zone = 'memory';
            player.memory.push(c);
          }
          paidCost = true;
        }
      } else if (/^banish (?:a|an) card with floating memory from your graveyard/i.test(costAction)) {
        const gIdx = player.graveyard.findIndex((c) => hasKeyword(c, 'Floating Memory'));
        if (gIdx >= 0) {
          const [b] = player.graveyard.splice(gIdx, 1);
          b.zone = 'banishment';
          player.banishment.push(b);
          paidCost = true;
        }
      } else if (/^remove (a|an|one|two|three|four|five|six|seven|eight|nine|ten|\d+) (\w+) counters? from your champion$/i.test(costAction)) {
        const rm = costAction.match(/^remove (a|an|one|two|three|four|five|six|seven|eight|nine|ten|\d+) (\w+) counters? from your champion$/i)!;
        const need = parseNum(rm[1]);
        const ctype = rm[2].toLowerCase();
        const champ = player.field.find((c) => c.instanceId === player.championInstanceId);
        const have = champ?.counters[ctype] ?? 0;
        if (champ && have >= need) {
          champ.counters[ctype] = have - need;
          ctx.addLog(
            `${stackItem.name}: removed ${need} ${ctype} counter(s) from ${champ.name}.`,
            `${stackItem.nameZh}：從 ${champ.nameZh} 移除 ${need} 個 ${ctype} 指示物（剩餘 ${champ.counters[ctype]} 個）！`,
            controllerId
          );
          paidCost = true;
        }
      } else if (/^reveal (a|an|one|two|three|four|\d+) (.+?) cards? from your hand/i.test(costAction)) {
        const rvM = costAction.match(/^reveal (a|an|one|two|three|four|\d+) (.+?) cards? from your hand/i)!;
        const need = parseNum(rvM[1]);
        const filterStr = rvM[2].toUpperCase();
        const pool = [...player.hand, ...(/and\/or memory/i.test(costAction) ? player.memory : [])].filter((c) =>
          filterStr.split(/\s+AND\/OR\s+|\s+OR\s+|\s+/).some(
            (w) => w.length > 2 && (c.subtypes.includes(w) || c.types.includes(w) || c.elements.includes(w) || c.name.toUpperCase().includes(w))
          )
        );
        if (pool.length >= need) {
          const picked = pool.slice(0, need);
          ctx.revealCards(
            controllerId,
            stackItem.nameZh || stackItem.name,
            picked,
            `展示 ${picked.length} 張符合條件的牌：${picked.map((c) => c.nameZh || c.name).join('、')}`
          );
          paidCost = true;
        }
      } else if (/^discard (?:a|an|one) card/i.test(costAction) && player.hand.length > 0) {
        const [d] = player.hand.splice(0, 1);
        d.zone = 'graveyard';
        player.graveyard.push(d);
        paidCost = true;
      } else {
        // Fallback: run cost clause then reward
        paidCost = resolveEffectClause(costAction, ctx, true);
      }
    }
    if (paidCost) {
      resolveEffectClause(rewardAction, ctx, true);
    } else {
      ctx.addLog(
        `${stackItem.name}: could not pay optional cost (${costAction}).`,
        `${stackItem.nameZh}：資源或目標不足，無法支付「${costAction}」。`,
        controllerId
      );
    }
    return true;
  }

  // 0c. Public Reveal clauses (ONLY trigger when an imperative Reveal instruction actually resolves — never on Look/Glimpse/unaccepted You may!)
  const isImperativeReveal = !/^if\s+/i.test(strippedYouMay) && !/^whenever\s+/i.test(strippedYouMay) && !/^you may\s+/i.test(strippedYouMay);
  const revTopMatch = isImperativeReveal ? clause.match(/reveal the top (a|an|one|two|three|four|five|six|\d+)?\s*cards? of your deck/i) : null;
  if (revTopMatch) {
    const player = state.players[controllerId];
    const cnt = revTopMatch[1] ? parseNum(revTopMatch[1]) : 1;
    if (player && player.mainDeck.length > 0) {
      const revealed = player.mainDeck.slice(0, cnt);
      ctx.revealCards(
        controllerId,
        stackItem.nameZh || stackItem.name,
        revealed,
        `展示牌庫頂 ${revealed.length} 張牌：${revealed.map((c) => c.nameZh || c.name).join('、')}`
      );
      resolvedAny = true;
    }
  }
  if (isImperativeReveal && /reveal all cards in your memory/i.test(clause)) {
    const player = state.players[controllerId];
    if (player) {
      ctx.revealCards(
        controllerId,
        stackItem.nameZh || stackItem.name,
        player.memory,
        `展示記憶區全部 ${player.memory.length} 張牌`
      );
      resolvedAny = true;
    }
  }
  if (isImperativeReveal && /reveal a card (?:at random )?from your memory/i.test(clause)) {
    const player = state.players[controllerId];
    if (player && player.memory.length > 0) {
      const pick = player.memory[Math.floor(Math.random() * player.memory.length)];
      ctx.revealCards(
        controllerId,
        stackItem.nameZh || stackItem.name,
        [pick],
        `從記憶區隨機展示：${pick.nameZh || pick.name}`
      );
      resolvedAny = true;
    }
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

  // 5b. Generic "Deal X damage ... where X is the amount of <el/type> ..."
  if (!resolvedAny && /deal X damage/i.test(clause)) {
    const player = state.players[controllerId];
    let xDmg = 0;
    if (player) {
      if (/phantasias? you control/i.test(clause)) {
        xDmg = player.field.filter((u) => u.types.includes('PHANTASIA')).length;
      } else if (/arcane element cards in your banishment/i.test(clause)) {
        xDmg = player.banishment.filter((c) => c.elements.some((e) => e.toUpperCase() === 'ARCANE')).length;
      } else if (/cards in your memory/i.test(clause)) {
        xDmg = player.memory.length;
      } else if (/allies you control/i.test(clause)) {
        xDmg = player.field.filter((u) => u.types.includes('ALLY')).length;
      }
    }
    const targetId = stackItem.targetIds[0] ?? (opponentId ? state.players[opponentId]?.championInstanceId : null);
    if (targetId && xDmg > 0) {
      ctx.dealDamage(targetId, xDmg, stackItem.name);
      resolvedAny = true;
    }
  }

  // 6. Buff / Debuff power & life (supports CARDNAME self-buffs and target buffs)
  const bothMatch = clause.match(/(?:gains?|gets?) \+(\d+) power and \+(\d+) life/i);
  if (bothMatch) {
    const p = parseInt(bothMatch[1], 10);
    const l = parseInt(bothMatch[2], 10);
    const isSelf = /\bCARDNAME\b/i.test(clause);
    const targetId = isSelf ? ctx.source?.instanceId : (stackItem.targetIds[0] ?? state.players[controllerId]?.championInstanceId);
    if (targetId) {
      ctx.buffUnit(targetId, p, l);
      resolvedAny = true;
    }
  } else {
    const powerMatch = clause.match(/(?:gains?|gets?) \+(\d+) power/i);
    if (powerMatch && !/(?:other allies|allies) you control/i.test(clause)) {
      const amt = parseInt(powerMatch[1], 10);
      const isSelf = /\bCARDNAME\b/i.test(clause) && !/\btarget\b/i.test(clause);
      const targetId = isSelf ? ctx.source?.instanceId : (stackItem.targetIds[0] ?? state.players[controllerId]?.championInstanceId);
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

  // 7b. AOE ally buffs: "Each other ally / Other allies / Allies you control get +X power" & Immortality grant
  const aoeAllyBuff = clause.match(/(?:each other ally|other allies|allies) you control gets? \+(\d+) power/i);
  if (aoeAllyBuff) {
    const amt = parseInt(aoeAllyBuff[1], 10);
    const excludeSelf = /other/i.test(aoeAllyBuff[0]);
    const allies =
      state.players[controllerId]?.field.filter(
        (u) => u.types.includes('ALLY') && (!excludeSelf || u.instanceId !== ctx.source?.instanceId)
      ) ?? [];
    for (const a of allies) {
      ctx.buffUnit(a.instanceId, amt, 0);
    }
    resolvedAny = true;
  }
  if (/allies you control gain immortality/i.test(clause)) {
    const allies = state.players[controllerId]?.field.filter((u) => u.types.includes('ALLY')) ?? [];
    for (const a of allies) {
      a.grantedImmortalityUntilTurn = state.turnNumber;
    }
    ctx.addLog(
      `${stackItem.name}: allies you control gain Immortality until end of turn.`,
      `${stackItem.nameZh}：你控制的盟友本回合獲得「不滅 (Immortality)」！`,
      controllerId
    );
    resolvedAny = true;
  }

  // 7b2. Destroy all allies (e.g. Lavastorm) / End combat phase (e.g. Aenean Frozen Shunt, Override Access)
  if (/\bdestroy all allies\b/i.test(clause)) {
    for (const pid of state.playerOrder) {
      const allies = state.players[pid].field.filter((u) => u.types.includes('ALLY')).map((u) => u.instanceId);
      for (const id of allies) ctx.destroyOrBanish(id, 'graveyard');
    }
    ctx.addLog(`${stackItem.name}: destroyed all allies!`, `${stackItem.nameZh}：摧毀了場上所有盟友！`, controllerId);
    resolvedAny = true;
  }
  if (/\bend the combat phase\b/i.test(clause) && state.combat) {
    const atkCard = state.combat.attackCard;
    if (atkCard) {
      const owner = state.players[atkCard.ownerId];
      if (owner) {
        atkCard.zone = 'graveyard';
        owner.graveyard.push(atkCard);
      }
    }
    state.combat = null;
    state.phase = 'MAIN';
    ctx.addLog(`${stackItem.name}: ended the combat phase!`, `${stackItem.nameZh}：直接結束了戰鬥階段！`, controllerId);
    resolvedAny = true;
  }

  // 7b3. Each player draws / discards / mills / banishes from graveyard
  const eachDrawMatch = clause.match(/each player draws (a|an|one|two|three|\d+) cards?/i);
  if (eachDrawMatch) {
    const cnt = parseNum(eachDrawMatch[1]);
    for (const pid of state.playerOrder) ctx.drawCards(pid, cnt);
    ctx.addLog(`${stackItem.name}: each player drew ${cnt} card(s).`, `${stackItem.nameZh}：雙方玩家各自抽了 ${cnt} 張牌。`, controllerId);
    resolvedAny = true;
  }
  if (/each player puts the top (?:a|an|one|two|three|\d+)?\s*cards? of their deck into their graveyard/i.test(clause)) {
    const m = clause.match(/each player puts the top (a|an|one|two|three|\d+)?\s*cards? of their deck/i);
    const cnt = m?.[1] ? parseNum(m[1]) : 1;
    for (const pid of state.playerOrder) {
      const pl = state.players[pid];
      for (let i = 0; i < cnt && pl.mainDeck.length > 0; i++) {
        const c = pl.mainDeck.shift()!;
        c.zone = 'graveyard';
        pl.graveyard.push(c);
      }
    }
    ctx.addLog(`${stackItem.name}: each player milled ${cnt} card(s).`, `${stackItem.nameZh}：雙方玩家各自將牌庫頂 ${cnt} 張牌送入墓地。`, controllerId);
    resolvedAny = true;
  }
  const eachOppBanGy = clause.match(/each opponent banishes (a|an|one|two|three|\d+) cards? from their graveyard/i);
  if (eachOppBanGy) {
    const cnt = parseNum(eachOppBanGy[1]);
    for (const pid of state.playerOrder) {
      if (pid === controllerId) continue;
      const opp = state.players[pid];
      for (let i = 0; i < cnt && opp.graveyard.length > 0; i++) {
        const c = opp.graveyard.shift()!;
        c.zone = 'banishment';
        opp.banishment.push(c);
      }
    }
    ctx.addLog(`${stackItem.name}: each opponent banished ${cnt} card(s) from graveyard.`, `${stackItem.nameZh}：對手從墓地放逐了 ${cnt} 張牌。`, controllerId);
    resolvedAny = true;
  }

  // 7b4. Reveal cards from top of deck until you reveal a(n) <trait> card (e.g. Celestial Calling, Gaia's Songbird)
  const revUntilMatch = clause.match(/reveal cards from the top of your deck until you reveal (?:a|an) ([^.]+?) card\./i);
  if (revUntilMatch) {
    const player = state.players[controllerId];
    if (player && player.mainDeck.length > 0) {
      const reqWords = revUntilMatch[1].toUpperCase().split(/\s+/).filter((w) => w !== 'ELEMENT');
      const flipped: CardInstance[] = [];
      let found: CardInstance | null = null;
      while (player.mainDeck.length > 0) {
        const top = player.mainDeck.shift()!;
        flipped.push(top);
        const matchesAll = reqWords.every(
          (w) => top.elements.includes(w) || top.types.includes(w) || top.subtypes.includes(w) || top.classes.includes(w)
        );
        if (matchesAll) {
          found = top;
          break;
        }
      }
      ctx.revealCards(
        controllerId,
        stackItem.nameZh || stackItem.name,
        flipped,
        found
          ? `從牌庫頂連續展示 ${flipped.length} 張牌，找到「${found.nameZh || found.name}」！`
          : `展示牌庫共 ${flipped.length} 張牌，未找到符合條件的卡牌。`
      );
      const rest = found ? flipped.filter((c) => c.instanceId !== found!.instanceId) : flipped;
      for (const r of rest) {
        r.zone = 'mainDeck';
        player.mainDeck.push(r);
      }
      if (found) {
        const toBanish = /banish that card/i.test(clause);
        found.zone = toBanish ? 'banishment' : 'hand';
        if (toBanish) {
          found.playableFromBanishment = true;
          player.banishment.push(found);
        } else {
          player.hand.push(found);
        }
      }
      resolvedAny = true;
    }
  }

  // 7b5. Return card from graveyard to hand/memory (e.g. Aenean Cyclic Winds, Automaton Beastkeeper)
  const retGyMatch = clause.match(/return (?:target |a |an )?(\w+)?\s*(?:ally |spell )?card from your graveyard to your (hand|memory)/i);
  if (retGyMatch) {
    const player = state.players[controllerId];
    const filterWord = retGyMatch[1]?.toUpperCase();
    const dest = retGyMatch[2].toLowerCase() as 'hand' | 'memory';
    if (player) {
      const idx = player.graveyard.findIndex(
        (c) =>
          !filterWord ||
          filterWord === 'TARGET' ||
          c.types.includes(filterWord) ||
          c.subtypes.includes(filterWord) ||
          c.elements.includes(filterWord)
      );
      if (idx >= 0) {
        const [c] = player.graveyard.splice(idx, 1);
        c.zone = dest;
        player[dest].push(c);
        ctx.addLog(
          `${stackItem.name}: returned ${c.name} from graveyard to ${dest}.`,
          `${stackItem.nameZh}：將墓地的 ${c.nameZh} 放回${dest === 'hand' ? '手牌' : '記憶區'}！`,
          controllerId
        );
        resolvedAny = true;
      }
    }
  }

  // 7b6. "You gain agility N" / "can't recover until end of turn" / generic "choose a card name"
  const gainAgilMatch = clause.match(/you gain agility (\d+)/i);
  if (gainAgilMatch) {
    const player = state.players[controllerId];
    if (player) {
      player.agilityThisTurn = (player.agilityThisTurn ?? 0) + parseInt(gainAgilMatch[1], 10);
      ctx.addLog(`${stackItem.name}: gained Agility ${gainAgilMatch[1]} this turn.`, `${stackItem.nameZh}：本回合獲得 Agility ${gainAgilMatch[1]}！`, controllerId);
      resolvedAny = true;
    }
  }
  if (/target (?:opponent|player) can['’]t recover until end of turn/i.test(clause) && opponentId) {
    state.players[opponentId].cannotRecoverUntilTurn = state.turnNumber;
    ctx.addLog(`${stackItem.name}: opponent can't recover until end of turn.`, `${stackItem.nameZh}：對手直到回合結束無法回復生命！`, controllerId);
    resolvedAny = true;
  }
  if (/(?:choose an? (?:ally )?card name|name a card)/i.test(clause) && ctx.source) {
    const isAllyName = /choose an ally card name/i.test(clause);
    ctx.openNameCard(
      controllerId,
      ctx.source.slug,
      ctx.source.instanceId,
      stackItem.nameZh || stackItem.name,
      `【宣告牌名】請為 ${stackItem.nameZh || stackItem.name} 選擇一個牌名：`,
      isAllyName ? 'ALLY' : undefined
    );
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
        const tok: CardInstance = {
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
        };
        player.field.push(tok);
        ctx.onObjectEntered(controllerId, tok);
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
  if (/opponent discards a card at random from their memory/i.test(clause) && opponentId) {
    const opp = state.players[opponentId];
    if (opp && opp.memory.length > 0) {
      const randIdx = Math.floor(Math.random() * opp.memory.length);
      const [disc] = opp.memory.splice(randIdx, 1);
      disc.zone = 'graveyard';
      opp.graveyard.push(disc);
      ctx.addLog(
        `${opp.name} discarded ${disc.name} at random from memory.`,
        `${opp.name} 從記憶區隨機棄掉了 ${disc.nameZh}。`,
        opponentId
      );
      resolvedAny = true;
    }
  } else if (/opponent discards a card/i.test(clause) && opponentId) {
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
    const wakeUp = /wake up and transform|transform[\s\S]{0,25}then wake it up/i.test(clause);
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
    const unlessPayMatch = clause.match(/unless its controller pays \((\d+)\)/i);
    if (unlessPayMatch) {
      const amt = parseInt(unlessPayMatch[1], 10);
      const dest = /banish the card/i.test(clause) ? 'banishment' : 'graveyard';
      promptNegateUnlessPay(ctx, {
        payCost: amt,
        destination: dest,
        sourceLabel: stackItem.nameZh || stackItem.name,
      });
      resolvedAny = true;
    } else {
      const dest = /banish the card/i.test(clause)
        ? 'banishment'
        : /into its owner['’]s memory/i.test(clause)
          ? 'memory'
          : 'graveyard';
      const negated = executeImmediateNegate(ctx, {
        destination: dest,
        sourceLabel: stackItem.nameZh || stackItem.name,
        allowTriggers: /trigger/i.test(clause),
      });
      if (negated) resolvedAny = true;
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
      // Fabled Emerald Fatestone: "[Guo Jia Bonus] Whenever you suppress an object, put a quest counter on your champion."
      const ctrlPlayer = state.players[controllerId];
      if (ctrlPlayer?.field.some((f) => f.slug === 'fabled-emerald-fatestone')) {
        const ch = ctrlPlayer.field.find((c) => c.instanceId === ctrlPlayer.championInstanceId);
        if (ch && /Guo Jia/i.test(ch.name)) {
          ch.counters['quest'] = (ch.counters['quest'] ?? 0) + 1;
          ctx.addLog(
            'Fabled Emerald Fatestone: suppressed an object -> put 1 quest counter on Guo Jia!',
            'Fabled Emerald Fatestone 觸發：壓制物件，在郭嘉身上放置 1 個 quest 指示物！',
            controllerId
          );
        }
      }
      resolvedAny = true;
    }
  }
  if (/\bgains?\s+spellshroud\b/i.test(clause)) {
    const targetId = stackItem.targetIds[0] ?? state.players[controllerId]?.championInstanceId;
    const unit = state.playerOrder.flatMap((pid) => state.players[pid].field).find((u) => u.instanceId === targetId);
    if (unit) {
      unit.grantedSpellshroudUntilTurn = state.turnNumber + (/beginning of your next turn/i.test(clause) ? 1 : 0);
      ctx.addLog(
        `${stackItem.name}: ${unit.name} gains Spellshroud.`,
        `${stackItem.nameZh}：${unit.nameZh} 獲得「法術護罩 (Spellshroud)」！`,
        controllerId
      );
      resolvedAny = true;
    }
  }
  if (/\bgains?\s+stealth\b/i.test(clause)) {
    const targetId = stackItem.targetIds[0] ?? state.players[controllerId]?.championInstanceId;
    const unit = state.playerOrder.flatMap((pid) => state.players[pid].field).find((u) => u.instanceId === targetId);
    if (unit) {
      unit.grantedStealthUntilTurn = state.turnNumber + (/beginning of your next turn/i.test(clause) ? 1 : 0);
      ctx.addLog(
        `${stackItem.name}: ${unit.name} gains Stealth.`,
        `${stackItem.nameZh}：${unit.nameZh} 獲得「潛行 (Stealth)」！`,
        controllerId
      );
      resolvedAny = true;
    }
  }
  if (/\bbecomes?\s+distant\b/i.test(clause)) {
    const targetId = stackItem.targetIds[0] ?? state.players[controllerId]?.championInstanceId;
    const unit = state.playerOrder.flatMap((pid) => state.players[pid].field).find((u) => u.instanceId === targetId);
    if (unit) {
      unit.distant = true;
      ctx.addLog(
        `${stackItem.name}: ${unit.name} becomes Distant (until end of controller's turn).`,
        `${stackItem.nameZh}：${unit.nameZh} 進入「遠距 (Distant)」狀態（直到控制者回合結束）！`,
        controllerId
      );
      resolvedAny = true;
    }
  }
  if (/\bbecomes?\s+fostered\b/i.test(clause)) {
    const targetId = stackItem.targetIds[0] ?? ctx.source?.instanceId;
    const unit = state.playerOrder.flatMap((pid) => state.players[pid].field).find((u) => u.instanceId === targetId);
    if (unit) {
      unit.fostered = true;
      ctx.addLog(
        `${stackItem.name}: ${unit.name} becomes Fostered.`,
        `${stackItem.nameZh}：${unit.nameZh} 成為「培育 (Fostered)」狀態！`,
        controllerId
      );
      resolvedAny = true;
    }
  }
  if (/\bdelevel your champion\b/i.test(clause)) {
    if (ctx.delevelChampion(controllerId)) resolvedAny = true;
  }

  // 8. Gains/gets +X life / Recover X (Official CR: Recover ALWAYS removes damage from YOUR champion, NEVER stackItem.targetIds[0]!)
  const lifeMatch = clause.match(/(?:(?:gains?|gets?) \+(\d+) life|recover (\d+))/i);
  if (lifeMatch && !bothMatch) {
    const amt = parseInt(lifeMatch[1] || lifeMatch[2], 10);
    const isBuffLife = /(?:gains?|gets?) \+/i.test(lifeMatch[0]);
    const targetId = isBuffLife
      ? (stackItem.targetIds[0] ?? state.players[controllerId]?.championInstanceId)
      : state.players[controllerId]?.championInstanceId;
    if (targetId && amt > 0) {
      if (isBuffLife) {
        ctx.buffUnit(targetId, 0, amt);
      } else {
        ctx.healUnit(targetId, amt);
      }
      resolvedAny = true;
    }
  }

  // 8b. Banish/Sacrifice CARDNAME (for On Charge, Cascade, activated triggers like Memento Pocketwatch / Bygone Days)
  if (/\bbanish CARDNAME\b/i.test(clause) && ctx.source && ctx.source.zone === 'field') {
    ctx.destroyOrBanish(ctx.source.instanceId, 'banishment', false);
    resolvedAny = true;
  }
  if (/\bsacrifice CARDNAME\b/i.test(clause) && ctx.source && ctx.source.zone === 'field') {
    ctx.destroyOrBanish(ctx.source.instanceId, 'graveyard', true);
    resolvedAny = true;
  }
  // Return target ... to its owner's hand
  if (/return target .+ to its owner['’]s hand/i.test(clause) && stackItem.targetIds[0]) {
    ctx.destroyOrBanish(stackItem.targetIds[0], 'hand', false);
    resolvedAny = true;
  }
  // Leading "Until end of turn, (target opponent|opponents|players) can't recover"
  if (/until end of turn,\s*(?:target opponent|opponents|players) can['’]t recover/i.test(clause)) {
    const targets = /players/i.test(clause)
      ? state.playerOrder
      : state.playerOrder.filter((id) => id !== controllerId);
    for (const pid of targets) {
      state.players[pid].cannotRecoverUntilTurn = state.turnNumber;
    }
    ctx.addLog(`${stackItem.name}: prevented recovery until end of turn.`, `${stackItem.nameZh}：本回合結束前無法回復生命！`, controllerId);
    resolvedAny = true;
  }
  // Put all/target <filter> cards from your banishment into your graveyard/memory/hand (e.g. Harrow the Saved!)
  const banToZone = clause.match(/put (?:target|all) ([^.]+?) cards? from your banishment into your (graveyard|memory|hand)/i);
  if (banToZone) {
    const player = state.players[controllerId];
    const dest = banToZone[2].toLowerCase() as 'graveyard' | 'memory' | 'hand';
    if (player) {
      const isAll = /\bput all\b/i.test(clause);
      const kw = banToZone[1].toUpperCase();
      let moved = 0;
      for (let i = player.banishment.length - 1; i >= 0; i--) {
        const c = player.banishment[i];
        if (kw.includes('NON-CHAMPION') && c.types.includes('CHAMPION')) continue;
        if (kw.includes('NON-REGALIA') && c.types.includes('REGALIA')) continue;
        const match = kw.includes('SPECTER')
          ? c.subtypes.includes('SPECTER')
          : kw.includes('ALLY')
            ? c.types.includes('ALLY')
            : true;
        if (match) {
          player.banishment.splice(i, 1);
          c.zone = dest;
          player[dest].push(c);
          moved++;
          if (!isAll) break;
        }
      }
      if (moved > 0 && /recover X\b/i.test(clause) && player.championInstanceId) {
        ctx.healUnit(player.championInstanceId, moved);
      }
      ctx.addLog(
        `${stackItem.name}: moved ${moved} card(s) from banishment to ${dest}.`,
        `${stackItem.nameZh}：將放逐區 ${moved} 張符合條件的牌移入${dest === 'graveyard' ? '墓地' : dest === 'memory' ? '記憶區' : '手牌'}！`,
        controllerId
      );
      resolvedAny = true;
    }
  }
  // Empower X / Empower X+N
  const empX = clause.match(/\bempower X(?:\+(\d+))?\b/i);
  if (empX) {
    const bonus = empX[1] ? parseInt(empX[1], 10) : 0;
    const champ = state.players[controllerId]?.field.find((c) => c.instanceId === state.players[controllerId]?.championInstanceId);
    if (champ) {
      const amt = Math.max(1, bonus + 1);
      champ.counters['empower'] = (champ.counters['empower'] ?? 0) + amt;
      ctx.addLog(`${stackItem.name}: Empower ${amt}.`, `${stackItem.nameZh}：獲得 Empower ${amt}！`, controllerId);
      resolvedAny = true;
    }
  }
  // Each opponent sacrifices / Target player sacrifices
  if (/(?:each opponent|target players? each) sacrifices? (?:an?|all) (\w+)/i.test(clause)) {
    const m = clause.match(/(?:each opponent|target players? each) sacrifices? (an?|all) (\w+)/i)!;
    const isAll = m[1].toLowerCase() === 'all';
    const trait = m[2].toUpperCase().replace(/S$/, '');
    const opp = opponentId ? state.players[opponentId] : undefined;
    if (opp) {
      for (const u of [...opp.field]) {
        if (u.types.includes('CHAMPION')) continue;
        if (u.types.includes(trait) || u.subtypes.includes(trait) || u.name.toUpperCase().includes(trait)) {
          ctx.destroyOrBanish(u.instanceId, 'graveyard', true);
          if (!isAll) break;
        }
      }
      resolvedAny = true;
    }
  }
  // Target unit/weapon gains taunt / omnishroud / true sight / unblockable until end of turn
  if (/\bgains?\s+(?:taunt|omnishroud|true sight|unblockable)\b/i.test(clause)) {
    const tid = stackItem.targetIds[0] ?? state.players[controllerId]?.championInstanceId;
    const unit = tid ? state.playerOrder.flatMap((pid) => state.players[pid].field).find((u) => u.instanceId === tid) : undefined;
    if (unit && /\btaunt\b/i.test(clause)) {
      unit.grantedTauntUntilTurn = state.turnNumber;
    }
    resolvedAny = true;
  }

  // 9. Rest / Wake / Destroy / Banish / Bounce target
  if (/rest target/i.test(clause) && stackItem.targetIds[0]) {
    ctx.restUnit(stackItem.targetIds[0], true);
    resolvedAny = true;
  }
  if (/wake (?:up )?(?:target|your champion|CARDNAME|all allies)/i.test(clause)) {
    const player = state.players[controllerId];
    if (/wake up all allies you control/i.test(clause) && player) {
      for (const u of player.field) {
        if (u.types.includes('ALLY')) ctx.restUnit(u.instanceId, false);
      }
      resolvedAny = true;
    } else if (/wake up CARDNAME/i.test(clause) && ctx.source) {
      ctx.restUnit(ctx.source.instanceId, false);
      resolvedAny = true;
    } else {
      const tid = stackItem.targetIds[0] ?? player?.championInstanceId;
      if (tid) {
        ctx.restUnit(tid, false);
        resolvedAny = true;
      }
    }
  }
  // 9b. High-frequency Action & Ability clauses (audited across all 2,792 cards!)
  if (/\bprevent\b[\s\S]{0,60}\bdamage\b/i.test(clause) && !resolvedAny) {
    const player = state.players[controllerId];
    const champ = player?.field.find((c) => c.instanceId === player.championInstanceId);
    const lv = champ?.level ?? 0;
    let amt = 3;
    const plusLv = clause.match(/(\d+)\s*\+\s*LV\b/i);
    const numPrev = clause.match(/(?:next|if)\s+(\d+)(?:\s+or less)?\s+damage/i);
    if (plusLv) amt = parseInt(plusLv[1], 10) + lv;
    else if (numPrev) amt = parseInt(numPrev[1], 10);
    else if (/reveal any amount of wind element cards from your memory/i.test(clause) && player) {
      amt = Math.max(1, player.memory.filter((c) => c.elements.includes('WIND')).length);
    }
    const tid = /your champion/i.test(clause)
      ? player?.championInstanceId
      : (stackItem.targetIds[0] ?? player?.championInstanceId);
    if (tid) {
      ctx.addPreventDamage(tid, amt);
      resolvedAny = true;
    }
  }
  const alliesBuffM = clause.match(/allies you control get (?:your choice of )?\+(\d+)\s*(power|life)(?:\s*(?:and|or)\s*\+(\d+)\s*(power|life))?/i);
  if (alliesBuffM) {
    const player = state.players[controllerId];
    if (player) {
      const p1 = alliesBuffM[2].toLowerCase() === 'power' ? parseInt(alliesBuffM[1], 10) : 0;
      const l1 = alliesBuffM[2].toLowerCase() === 'life' ? parseInt(alliesBuffM[1], 10) : 0;
      for (const u of player.field) {
        if (u.types.includes('ALLY')) ctx.buffUnit(u.instanceId, p1, l1);
      }
      resolvedAny = true;
    }
  }
  if (/\bend the combat phase\b/i.test(clause)) {
    if (state.combat) {
      if (state.combat.attackCard) {
        const atkOwner = state.players[state.combat.attackCard.controllerId];
        if (atkOwner) {
          state.combat.attackCard.zone = 'graveyard';
          atkOwner.graveyard.push(state.combat.attackCard);
        }
      }
      state.combat = null;
      state.phase = 'MAIN';
      state.stack = [];
      ctx.addLog(`${stackItem.name}: ended the combat phase!`, `${stackItem.nameZh}：立即結束戰鬥階段！`, controllerId);
    }
    resolvedAny = true;
  }
  const retGyTgt = clause.match(/return (?:a |up to one )?target ([^.]+?) card from your graveyard to your (memory|hand)/i);
  if (retGyTgt) {
    const player = state.players[controllerId];
    const dest = retGyTgt[2].toLowerCase() as 'memory' | 'hand';
    const filterWords = retGyTgt[1].toUpperCase().split(/\s+/);
    if (player) {
      const gIdx = player.graveyard.findIndex((c) =>
        filterWords.every((w) =>
          ['ELEMENT', 'CARD'].includes(w) ||
          c.elements.includes(w) ||
          c.types.includes(w) ||
          c.subtypes.includes(w) ||
          c.classes.includes(w)
        )
      );
      if (gIdx >= 0) {
        const [ret] = player.graveyard.splice(gIdx, 1);
        ret.zone = dest;
        player[dest].push(ret);
        ctx.addLog(`${stackItem.name}: returned ${ret.name} from graveyard to ${dest}.`, `${stackItem.nameZh}：將墓地的 ${ret.nameZh} 放回${dest === 'memory' ? '記憶區' : '手牌'}！`, controllerId);
      }
      resolvedAny = true;
    }
  }
  const banToField = clause.match(/put (?:target|all) ([^.]+?) cards? from your banishment onto the field/i);
  if (banToField) {
    const player = state.players[controllerId];
    if (player) {
      const isAll = /\bput all\b/i.test(clause);
      const kw = banToField[1].toUpperCase();
      let moved = 0;
      for (let i = player.banishment.length - 1; i >= 0; i--) {
        const c = player.banishment[i];
        if (c.types.includes('CHAMPION')) continue;
        const match =
          kw.includes('FATESTONE') ? c.subtypes.includes('FATESTONE') || /fatestone/i.test(c.name)
          : kw.includes('SPECTER') ? c.subtypes.includes('SPECTER')
          : kw.includes('ALLY') ? c.types.includes('ALLY')
          : true;
        if (match) {
          player.banishment.splice(i, 1);
          c.zone = 'field';
          c.rested = false;
          player.field.push(c);
          ctx.onObjectEntered(controllerId, c);
          moved++;
          if (!isAll) break;
        }
      }
      if (moved > 0) {
        ctx.addLog(`${stackItem.name}: put ${moved} card(s) from banishment onto field.`, `${stackItem.nameZh}：將放逐區 ${moved} 張牌放回戰場！`, controllerId);
      }
      resolvedAny = true;
    }
  }
  const drawPlusX = clause.match(/draw (\d+)\s*\+\s*X cards?/i);
  if (drawPlusX) {
    ctx.drawCards(controllerId, parseInt(drawPlusX[1], 10));
    resolvedAny = true;
  }
  const eachRec = clause.match(/each player recovers? (\d+)/i);
  if (eachRec) {
    const amt = parseInt(eachRec[1], 10);
    for (const pid of state.playerOrder) {
      const cid = state.players[pid]?.championInstanceId;
      if (cid) ctx.healUnit(cid, amt);
    }
    resolvedAny = true;
  }
  const remCtr = clause.match(/remove (a|an|one|two|three|four|five|\d+)\s+(\w+)\s+counters? from/i);
  if (remCtr) {
    const cnt = parseNum(remCtr[1]);
    const ctrName = remCtr[2].toLowerCase();
    const tid = stackItem.targetIds[0];
    const target = tid ? state.playerOrder.flatMap((pid) => state.players[pid].field).find((u) => u.instanceId === tid) : undefined;
    if (target && (target.counters[ctrName] ?? 0) > 0) {
      target.counters[ctrName] = Math.max(0, target.counters[ctrName] - cnt);
      ctx.addLog(`${stackItem.name}: removed ${cnt} ${ctrName} counter(s) from ${target.name}.`, `${stackItem.nameZh}：從 ${target.nameZh} 移除 ${cnt} 個 ${ctrName} 指示物！`, controllerId);
    }
    resolvedAny = true;
  }
  if (/materialize a (?:regalia|champion|weapon|item|card)/i.test(clause)) {
    ctx.grantMaterialize(controllerId, 1);
    resolvedAny = true;
  }
  const nextAtkBuff = clause.match(/next attack[\s\S]{0,40}gets? \+(\d+)\s*power/i);
  if (nextAtkBuff) {
    const amt = parseInt(nextAtkBuff[1], 10);
    const tid = stackItem.targetIds[0] ?? state.players[controllerId]?.championInstanceId;
    if (tid) {
      ctx.buffUnit(tid, amt, 0);
      resolvedAny = true;
    }
  }
  if (!resolvedAny && /deal (?:LV|\d+\+LV|\d+\+X|X) damage/i.test(clause)) {
    const player = state.players[controllerId];
    const champ = player?.field.find((c) => c.instanceId === player.championInstanceId);
    const lv = champ?.level ?? 0;
    let dmg = lv;
    const plusM = clause.match(/deal (\d+)\s*\+\s*(?:LV|X) damage/i);
    if (plusM) dmg = parseInt(plusM[1], 10) + Math.max(1, lv);
    else if (/amount of wind element objects you control/i.test(clause) && player) {
      dmg = player.field.filter((f) => f.elements.includes('WIND')).length;
    } else if (/amount of .* you control/i.test(clause) && player) {
      dmg = Math.max(1, player.field.length - 1);
    }
    if (/\bto all\b/i.test(clause)) {
      const nonAstra = /non-astra/i.test(clause);
      for (const pid of state.playerOrder) {
        for (const u of [...state.players[pid].field]) {
          if ((u.types.includes('ALLY') || u.types.includes('CHAMPION')) && (!nonAstra || !u.elements.includes('ASTRA'))) {
            ctx.dealDamage(u.instanceId, Math.max(1, dmg), stackItem.name);
          }
        }
      }
      resolvedAny = true;
    } else if (stackItem.targetIds[0]) {
      ctx.dealDamage(stackItem.targetIds[0], Math.max(1, dmg), stackItem.name);
      resolvedAny = true;
    }
  }
  if (/rest (?:up to \w+|all) (?:target )?(?:allies|units)/i.test(clause)) {
    const oppId = state.playerOrder.find((id) => id !== controllerId);
    const opp = oppId ? state.players[oppId] : undefined;
    if (opp) {
      for (const u of opp.field) {
        if (u.types.includes('ALLY')) ctx.restUnit(u.instanceId, true);
      }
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
  allowedTypes?: string[];
  maxMemoryCost?: number;
  maxReserveCost?: number;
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
    // Exclude activated ability lines, phase triggers, and "Whenever ..." triggers when playing a permanent
    text = text
      .split(/\n+/)
      .filter((line) => {
        const l = line.trim();
        if (!l) return false;
        if (/^(?:\[[^\]]+\]\s*)*(?:At the beginning of|Whenever )/i.test(l)) return false;
        if (/^(?:\[[^\]]+\]\s*)*Negate target/i.test(l)) return false;
        const colonIdx = l.indexOf(':');
        if (colonIdx > 0 && !/^(?:\[[^\]]+\]\s*)*On Enter/i.test(l)) {
          const costPart = l.slice(0, colonIdx);
          if (/\[REST\]|\bRest\b|\bBanish\b|\bSacrifice\b|\(\d+\)|\(X\)/i.test(costPart)) return false;
        }
        return true;
      })
      .join('\n');
  }
  // Official Keyword #61 & #62: Link / Link Shield requires selecting a legal linked object on enter!
  if (mode === 'PLAY_CARD') {
    const linkReq = getLinkRequirement(effectText);
    if (linkReq) {
      return {
        needsTarget: true,
        required: true,
        allyOnly: linkReq.allowedTypes?.length === 1 && linkReq.allowedTypes[0] === 'ALLY',
        championOnly: false,
        nonChampionOnly: !linkReq.allowedTypes?.includes('CHAMPION'),
        allowedTypes: linkReq.allowedTypes,
        requiredSubtype: linkReq.requiredSubtype,
        controllerFilter: 'ANY',
        labelZh: linkReq.labelZh,
      };
    }
  }

  // Strip player/opponent targets & stack-activation targets so they don't falsely require a field unit target!
  const fieldTargetText = text
    .replace(/\btarget\s+(?:opponent|player)s?\b/gi, '')
    .replace(/\bnegate\s+(?:up to one\s+)?target\s+(?:(?:spell|action|ally|non-attack|advanced element|on enter|upkeep|card)\s+)*(?:activation|trigger)s?/gi, '');

  if (!/\btarget\b/i.test(fieldTargetText)) {
    return {
      needsTarget: false,
      required: false,
      allyOnly: false,
      championOnly: false,
      nonChampionOnly: false,
      labelZh: '',
    };
  }
  const optional = /up to one target|you may/i.test(fieldTargetText);
  const subAllyMatch =
    fieldTargetText.match(/target\s+(?!opposing\b|attacking\b)(\w+)\s+ally\b/i) ??
    fieldTargetText.match(/\btarget\s+(Beast|Shenju|Fatebound|Chessman|Horse|Animal|Human|Automaton|Slime)\b/i);
  const requiredSubtype = subAllyMatch ? subAllyMatch[1].toUpperCase() : undefined;

  const allyItemWeapon = /target\s+ally,\s*item,\s*or\s*weapon/i.test(fieldTargetText);
  const itemOrWeapon = !allyItemWeapon && /target\s+(?:an?\s+)?item\s+or\s+weapon/i.test(fieldTargetText);
  const itemOnly = !allyItemWeapon && !itemOrWeapon && /\btarget\s+(?:\w+\s+)?item\b/i.test(fieldTargetText);
  const weaponOnly = !allyItemWeapon && !itemOrWeapon && /\btarget\s+(?:\w+\s+)?weapon\b/i.test(fieldTargetText);
  const phantasiaOnly = /\btarget\s+(?:\w+\s+)?phantasia\b/i.test(fieldTargetText);
  const domainOnly = /\btarget\s+(?:\w+\s+)?domain\b/i.test(fieldTargetText);
  const regaliaOnly = /\btarget\s+(?:\w+\s+)?regalia\b/i.test(fieldTargetText);
  const tokenOnly = /\btarget\s+token\b/i.test(fieldTargetText);
  const allyOnly =
    !allyItemWeapon &&
    !itemOrWeapon &&
    (/\btarget\s+(?:\w+\s+)?ally\b/i.test(fieldTargetText) || Boolean(requiredSubtype)) &&
    !/champion or ally/i.test(fieldTargetText);
  const championOnly =
    /\btarget\s+champion\b/i.test(fieldTargetText) && !/champion or ally/i.test(fieldTargetText);
  const nonChampionOnly =
    allyItemWeapon || itemOrWeapon || itemOnly || weaponOnly || /\btarget\s+non-champion\b/i.test(fieldTargetText);

  let allowedTypes: string[] | undefined;
  if (allyItemWeapon) allowedTypes = ['ALLY', 'ITEM', 'WEAPON'];
  else if (itemOrWeapon) allowedTypes = ['ITEM', 'WEAPON'];
  else if (itemOnly) allowedTypes = ['ITEM'];
  else if (weaponOnly) allowedTypes = ['WEAPON'];
  else if (phantasiaOnly) allowedTypes = ['PHANTASIA'];
  else if (domainOnly) allowedTypes = ['DOMAIN'];
  else if (regaliaOnly) allowedTypes = ['REGALIA'];
  else if (tokenOnly) allowedTypes = ['TOKEN'];

  // Parse cost restrictions like "with memory cost 0 or reserve cost 3 or less"
  let maxMemoryCost: number | undefined;
  let maxReserveCost: number | undefined;
  const memResMatch = fieldTargetText.match(
    /with memory cost (\d+)(?: or less)?,?\s*or reserve cost (\d+) or less/i
  );
  if (memResMatch) {
    maxMemoryCost = parseInt(memResMatch[1], 10);
    maxReserveCost = parseInt(memResMatch[2], 10);
  }

  const controllerFilter = /\btarget\b(?:\s+\w+){0,4}\s+(?:unit|ally|allies|champion|object|item|weapon|phantasia|domain)s?\s+you don't control\b|\bopposing\b/i.test(fieldTargetText)
    ? 'OPPONENT'
    : /\btarget\b(?:\s+\w+){0,4}\s+(?:unit|ally|allies|champion|object|item|weapon|phantasia|domain)s?\s+you control\b/i.test(fieldTargetText)
      ? 'SELF'
      : 'ANY';

  let labelZh = '場上單位';
  if (allyItemWeapon) labelZh = '盟友、物品或武器';
  else if (itemOrWeapon) labelZh = '物品或武器';
  else if (itemOnly) labelZh = maxReserveCost !== undefined ? `物品（M≤${maxMemoryCost} 或 R≤${maxReserveCost}）` : '物品';
  else if (weaponOnly) labelZh = '武器';
  else if (phantasiaOnly) labelZh = '幻象';
  else if (domainOnly) labelZh = '領域';
  else if (regaliaOnly) labelZh = '王權 (Regalia)';
  else if (tokenOnly) labelZh = '衍生物';
  else if (requiredSubtype) labelZh = `${requiredSubtype} 盟友`;
  else if (allyOnly) labelZh = '盟友';
  else if (championOnly) labelZh = '勇者';
  else if (nonChampionOnly) labelZh = '非勇者物件';

  return {
    needsTarget: true,
    required: !optional,
    allyOnly,
    championOnly,
    nonChampionOnly,
    allowedTypes,
    maxMemoryCost,
    maxReserveCost,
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
      // Official Keyword #12: Element Bonus strictly checks Champion's elements (incl. lineageElements), NOT Domain-enabled elements!
      const champEls = new Set((champ?.lineageElements ?? champ?.elements ?? []).map((e) => e.toUpperCase()));
      const cardEls = (card?.elements ?? []).map((e) => e.toUpperCase()).filter((e) => e !== 'NORM');
      const matchesEl = cardEls.length === 0 || cardEls.some((el) => champEls.has(el));
      if (!champ || !matchesEl) {
        return { ok: false, strippedLine: rest, skipReason: '【元素加成】勇者屬性與此牌不符' };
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
    } else if (/^Damage (\d+)\+$/i.test(tag)) {
      const dmgReq = parseInt(tag.match(/^Damage (\d+)\+$/i)![1], 10);
      if ((champ?.damage ?? 0) < dmgReq) {
        return { ok: false, strippedLine: rest, skipReason: `【Damage ${dmgReq}+】勇者傷害指示物不足` };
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
    const abClause = String(ctx.stackItem.payload.effectClause);
    if (abClause.startsWith('LINEAGE_RELEASE::')) {
      const [, innerSlug, lrEffect] = abClause.split('::');
      const player = ctx.state.players[ctx.controllerId];
      if (innerSlug === 'guo-jia-blessed-scion') {
        const fateIds = new Set(
          (player?.field ?? [])
            .filter(
              (u) =>
                u.subtypes.includes('FATESTONE') ||
                u.subtypes.includes('FATEBOUND') ||
                /fatestone|fatebound/i.test(u.name)
            )
            .map((u) => u.instanceId)
        );
        executeImmediateNegate(ctx, {
          destination: 'graveyard',
          sourceLabel: 'Guo Jia, Blessed Scion (Lineage Release)',
          allowTriggers: true,
          filter: (it) =>
            fateIds.size === 0 ||
            it.targetIds.some((t) => fateIds.has(t)) ||
            it.targetIds.length === 0,
          filterLabelZh: '指定你 Fatestone / Fatebound 物件的效果',
        });
        return true;
      }
      if (/^spirit-of-serene-/i.test(innerSlug)) {
        if (player?.championInstanceId) ctx.healUnit(player.championInstanceId, 6);
        ctx.addLog('Serene Spirit (Lineage Release): Recover 6.', '寧靜之靈【血脈解放】：回復 6 點生命！', ctx.controllerId);
        return true;
      }
      if (innerSlug === 'spirit-of-purity') {
        for (const pid of ctx.state.playerOrder) {
          const pl = ctx.state.players[pid];
          let b = 0;
          while (b < 2 && pl.graveyard.length > 0) {
            const c = pl.graveyard.shift()!;
            c.zone = 'banishment';
            pl.banishment.push(c);
            b++;
          }
        }
        ctx.addLog('Spirit of Purity (Lineage Release): each player banished up to 2 cards from graveyard.', '純淨之靈【血脈解放】：雙方玩家各自從墓地放逐至多 2 張牌！', ctx.controllerId);
        return true;
      }
      if (innerSlug === 'diana-keen-huntress') {
        ctx.grantMaterialize(ctx.controllerId, 1);
        ctx.addLog('Diana, Keen Huntress (Lineage Release): materialize a Gun card from your material deck.', 'Diana, Keen Huntress【血脈解放】：可從物質牌組物質化 1 張 Gun 牌！', ctx.controllerId);
        return true;
      }
      if (innerSlug === 'alice-distorted-queen') {
        const champ = player?.field.find((c) => c.instanceId === player.championInstanceId);
        const x = champ ? Math.max(champ.lineageCards?.length ?? 0, champ.lineage?.length ?? 0) : 0;
        const healAmt = 2 + x;
        if (champ) ctx.healUnit(champ.instanceId, healAmt);
        ctx.addLog(
          `Alice, Distorted Queen (Lineage Release): Recover 2+${x} = ${healAmt}!`,
          `Alice, Distorted Queen【血脈解放】：依血脈張數（${x}）回復 ${healAmt} 點生命！`,
          ctx.controllerId
        );
        return true;
      }
      if (innerSlug === 'alice-golden-queen') {
        let count = 0;
        for (const u of player?.field ?? []) {
          if (u.types.includes('ALLY') && !u.rested && (u.subtypes.includes('CHESSMAN') || /chess|pawn|rook|knight|bishop|queen/i.test(u.name))) {
            ctx.addPreventDamage(u.instanceId, 3);
            count++;
          }
        }
        ctx.addLog(
          `Alice, Golden Queen (Lineage Release): prevented next 3 damage to ${count} awake Chessman ally(ies).`,
          `Alice, Golden Queen【血脈解放】：使場上 ${count} 名清醒的 Chessman 盟友本回合防止接下來 3 點傷害！`,
          ctx.controllerId
        );
        return true;
      }
      if (innerSlug === 'ciel-omenbringer' && player) {
        const omens = player.banishment.filter((b) => (b.counters?.['omen'] ?? 0) > 0);
        if (omens.length > 0) {
          ctx.openCardSelect(
            ctx.controllerId,
            'ciel-omen-activate',
            'Ciel, Omenbringer【血脈解放】（選擇 1 張 Omen 立即啟動）',
            omens,
            0,
            1
          );
        } else {
          ctx.addLog('Ciel, Omenbringer (Lineage Release): no omens to activate.', 'Ciel, Omenbringer【血脈解放】：目前沒有可啟動的 Omen 牌。', ctx.controllerId);
        }
        return true;
      }
      resolveEffectClause(lrEffect || '', ctx);
      return true;
    }
    if (
      slug === 'coiled-fatestone' ||
      slug === 'idle-fatestone' ||
      slug === 'enfeebling-orb' ||
      slug === 'arisanna-lucent-arbiter' ||
      slug === 'fatestone-of-heaven' ||
      slug === 'avatar-of-byakko'
    ) {
      CUSTOM_EFFECTS[`${slug}-ability`](ctx);
      return true;
    }
    const ok = resolveEffectClause(abClause, ctx);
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

  const escaped = (ctx.source?.name ?? '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const normalizedFull = stripMarkdown(rawText).replace(new RegExp(escaped, 'g'), 'CARDNAME');

  // Handle "Cascade—" bullet blocks on Enter/Play/Abilities!
  if (/\bCascade\s*[—:-]/i.test(normalizedFull) && !/^(?:\[[^\]]+\]\s*)*(?:At the beginning of|Whenever )/i.test(normalizedFull.trim())) {
    if (resolveCascadeBlock(normalizedFull, ctx)) {
      return true;
    }
  }

  // Handle "Depending on ...—" conditional bullet blocks BEFORE splitting lines (fixes Zhang Jiao & all 16 cards!)
  if (/\bDepending on\b/i.test(normalizedFull) && !/^(?:\[[^\]]+\]\s*)*(?:On Hit|On Attack|Whenever|At the beginning of)/i.test(normalizedFull.trim())) {
    if (resolveDependingOnBlock(normalizedFull, ctx)) {
      return true;
    }
  }

  // Handle "Choose one—" / "Choose one or both—" / "Choose one. If CARDNAME is imbued, choose two instead—" modal cards!
  if (/Choose (?:one|one or both|two)(?:\.\s*If CARDNAME is imbued,\s*choose two instead)?\s*[—:-]/i.test(normalizedFull)) {
    if (resolveModalChooseBlock(normalizedFull, ctx)) {
      return true;
    }
  }

  // Strip activated abilities, phase triggers, "Whenever ..." triggers, and non-Enter triggers when resolving Enter/Play
  const lines = normalizedFull
    .split(/\n+/)
    .filter((line) => {
      const l = line.trim();
      if (!l) return false;
      if (/^(?:\[[^\]]+\]\s*)*(?:On Attack|On Death|On Hit|On Leave)\s*:/i.test(l)) return false;
      if (/^(?:\[[^\]]+\]\s*)*At the beginning of/i.test(l)) return false;
      if (/^(?:\[[^\]]+\]\s*)*Whenever /i.test(l)) return false;
      if (/^Lineage Release\b/i.test(l)) return false;
      if (/^You may activate this card from your material deck/i.test(l)) return false;
      if (/^(?:\[[^\]]+\]\s*)*(?:This card costs|Champion cards you materialize cost)/i.test(l)) return false;
      if (/^(?:Fast Activation|Hindered|Vigor|Taunt|Intercept|Stealth|True Sight|Spellshroud|Omnishroud|Immortality|Steadfast|Bulwark|Renewable|Floating Memory|Reservable|Efficiency|Pride \d+|Ranged \d+|Retort \d+|Cleave|Unblockable|Divine Relic|Imbue \d+|[\w\s']+ Lineage)(?:\s*\([^)]*\))?(?:,\s*(?:Fast Activation|Hindered|Vigor|Taunt|Intercept|Stealth|True Sight|Spellshroud|Omnishroud|Immortality|Steadfast|Bulwark|Renewable|Floating Memory|Reservable|Efficiency|Pride \d+|Ranged \d+|Retort \d+|Cleave|Unblockable|Divine Relic|Imbue \d+)(?:\s*\([^)]*\))?)*\.?$/i.test(l)) {
        return false;
      }
      const colonIdx = l.indexOf(':');
      if (colonIdx > 0 && !/^(?:\[[^\]]+\]\s*)*On Enter/i.test(l)) {
        const costPart = l.slice(0, colonIdx);
        if (/\[REST\]|\bRest CARDNAME\b|\bBanish CARDNAME\b|\bSacrifice CARDNAME\b|\(\d+\)|\(X\)/i.test(costPart)) {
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
    // Handle inline "Base sentence. Class Bonus: Replacement sentence instead." (common in older sets like Incendiary Fractal)
    let effectiveLine = line;
    const inlineCB = line.match(/^([\s\S]+?)\.\s*Class Bonus:\s*([\s\S]+)$/i);
    if (inlineCB && player) {
      if (ctx.source && matchesClassBonus(player, ctx.source)) {
        if (/\binstead\b/i.test(inlineCB[2])) {
          effectiveLine = inlineCB[2].trim();
        } else {
          if (resolveEffectClause(inlineCB[1].trim(), ctx)) resolvedAny = true;
          effectiveLine = inlineCB[2].trim();
        }
      } else {
        effectiveLine = inlineCB[1].trim();
      }
    }
    const bonusCheck = player
      ? checkLineBonusConditions(player, ctx.source, effectiveLine)
      : { ok: true, strippedLine: effectiveLine };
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
