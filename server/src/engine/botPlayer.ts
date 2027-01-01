import { v4 as uuid } from 'uuid';
import type { CardInstance, GameState, PlayerState } from '../types.js';
import { GameEngine } from './gameEngine.js';
import {
  calculateEffectiveCost,
  getActivatedAbility,
  getKindleLimit,
  getTargetRequirement,
  hasEffectiveOmnishroud,
  hasEffectiveReservable,
  hasEffectiveSpellshroud,
  hasEffectiveStealth,
  hasEnabledElements,
  hasKeyword,
  matchesClassBonus,
} from './effectRegistry.js';

type BotArchetype =
  | 'GUO_JIA'
  | 'DIAO_CHAN'
  | 'LORRAINE'
  | 'RAI'
  | 'ALICE_FIRE'
  | 'ARISANNA'
  | 'CIEL'
  | 'TONORIS'
  | 'KONGMING'
  | 'TEMPO';

const ARCHETYPE_LABELS: Record<BotArchetype, string> = {
  GUO_JIA: '郭嘉命石神獸套路',
  DIAO_CHAN: '貂蟬幻象控制套路',
  LORRAINE: '洛琳武器快攻套路',
  RAI: '萊伊奧術爆發套路',
  ALICE_FIRE: '火愛麗絲強攻套路',
  ARISANNA: '火藥師直傷套路',
  CIEL: '希爾節奏壓制套路',
  TONORIS: '托諾里斯領域推進',
  KONGMING: '孔明風系節奏套路',
  TEMPO: '標準節奏致勝套路',
};

const NEGATE_SLUGS = new Set([
  'glimmering-refusal',
  'frostbind',
  'acquiescing-rejection',
  'annul-spell',
  'tidal-lock',
  'glacial-binding',
  'flash-freeze',
  'astral-seal',
  'engulf',
  'incapacitate',
  'chains-of-absolution',
  'poised-occlusion',
  'profane-bindings',
  'blossoming-denial',
  'chained-charge',
  'frozen-dismissal',
  'imperial-accord',
  'surging-obstruction',
  'suffocating-ash',
  'tether-in-flames',
  'electrostatic-discharge',
  'regal-expulsion',
  'overpowering-defense',
  'counter-interference',
]);

const COMBAT_TRICK_SLUGS = new Set([
  'resolute-stand',
  'imperial-countermeasure',
  'cyclonic-fatestone',
  'freeze-stiff',
  'aenean-frozen-shunt',
  'override-access',
]);

export class BotPlayer {
  private static think(state: GameState, archetype: BotArchetype, textZh: string): void {
    state.botThought = {
      id: uuid(),
      strategy: ARCHETYPE_LABELS[archetype],
      textZh,
      timestamp: new Date().toISOString(),
    };
  }

  static detectArchetype(bot: PlayerState): BotArchetype {
    const allNames = [
      ...bot.field.map((c) => c.slug),
      ...bot.materialDeck.map((c) => c.slug),
      ...bot.hand.map((c) => c.slug),
    ].join(' ');
    if (/guo-jia|fatestone/.test(allNames)) return 'GUO_JIA';
    if (/diao-chan|crystalline-mirror|fractal-of-/.test(allNames)) return 'DIAO_CHAN';
    if (/alice-/.test(allNames)) return 'ALICE_FIRE';
    if (/arisanna-/.test(allNames)) return 'ARISANNA';
    if (/ciel-/.test(allNames)) return 'CIEL';
    if (/tonoris-/.test(allNames)) return 'TONORIS';
    if (/kongming-/.test(allNames)) return 'KONGMING';
    if (/lorraine-/.test(allNames)) return 'LORRAINE';
    if (/rai-/.test(allNames)) return 'RAI';
    return 'TEMPO';
  }

  /**
   * Executes a single legal, tournament-informed decision for the Bot.
   * Handles pending prompts, opponent-turn fast reactions, Materialize curve,
   * lethal sequencing, favorable board trades, and smart resource payments.
   */
  static step(state: GameState, botId: string): boolean {
    if (state.winnerId) return false;

    const bot = state.players[botId];
    const oppId = state.playerOrder.find((id) => id !== botId);
    const opp = oppId ? state.players[oppId] : null;
    if (!bot || !opp) return false;

    const arch = this.detectArchetype(bot);

    // 0. Smart Pending Prompt Resolution (works even during opponent's priority!)
    if (bot.pendingNameCard) {
      return this.resolveSmartNameCard(state, bot, opp, arch);
    }
    if (bot.pendingChoice) {
      return this.resolveSmartChoice(state, bot, opp, arch);
    }
    if (bot.pendingDeckView) {
      return this.resolveSmartDeckView(state, bot, opp, arch);
    }

    if (state.priorityPlayerId !== botId) return false;

    const isBotTurn = state.activePlayerId === botId;

    // 1. Stack Counterplay (Fast Negates, Guo Jia Lineage Release, Diao Chan Memory Spells!)
    if (state.stack.length > 0) {
      if (this.tryReactToStack(state, bot, opp, arch)) {
        return true;
      }
      GameEngine.passPriority(state, botId);
      return true;
    }

    // 2. Combat Defense (Fast Combat Tricks + Smart Intercept!)
    if (state.phase === 'COMBAT_DEFEND' && state.combat) {
      if (!isBotTurn) {
        if (this.tryDefendCombat(state, bot, opp, arch)) {
          return true;
        }
      }
      GameEngine.passPriority(state, botId);
      return true;
    }

    // 3. Materialize Phase (or triggered pendingMaterialize from Beseech / Beseeched Fatestone / Diana)
    if (
      isBotTurn &&
      state.stack.length === 0 &&
      ((state.phase === 'MATERIALIZE' && !bot.materializedThisTurn) || bot.pendingMaterialize > 0)
    ) {
      if (this.trySmartMaterialize(state, bot, opp, arch)) {
        return true;
      }
      if (bot.pendingMaterialize > 0) {
        bot.pendingMaterialize = 0; // Cannot afford any material card right now, continue Main Phase
      } else {
        GameEngine.passPriority(state, botId);
        return true;
      }
    }

    // 4. Opponent's End / Recollection Phase Fast Value (e.g. Diao Chan Memory Spell burn or Fast card draw!)
    if (!isBotTurn && (state.phase === 'END' || state.phase === 'RECOLLECTION')) {
      if (this.tryOpponentTurnValue(state, bot, opp, arch)) {
        return true;
      }
    }

    // 5. Bot's Main Phase: Lethal Sequencing -> Value Abilities -> Curve Plays -> Smart Combat
    if (isBotTurn && state.phase === 'MAIN' && state.stack.length === 0) {
      const lethal = this.checkLethalAvailable(state, bot, opp);
      if (lethal.isLethal && state.turnNumber > 1) {
        // 5a. Sequence pre-combat buffs / burn first during Lethal turn!
        const lethalSpell = this.findBestPlayableCard(state, bot, opp, arch, true);
        if (lethalSpell && this.tryPlayCardSmart(state, bot, opp, lethalSpell, arch, true)) {
          return true;
        }
        // 5b. Swing all awake attackers straight for Lethal!
        if (this.trySmartAttack(state, bot, opp, arch, true)) {
          return true;
        }
      }

      // 5c. Activate beneficial field abilities (Transform ready Fatestones, Quicksilver Grail draw, Enfeebling Orb, Backup Charger, Lost Providence, Avatar of Byakko!)
      if (this.trySmartFieldAbility(state, bot, opp, arch)) {
        return true;
      }

      // 5d. Activate from Material Deck during Main Phase (e.g. Lost Providence when hand needs cards!)
      const matMainCard = bot.materialDeck.find(
        (c) =>
          /activate this card from your material deck/i.test(c.effect ?? '') &&
          hasEnabledElements(bot, c).ok &&
          this.canPayMemory(state, bot, calculateEffectiveCost(bot, c, 'MATERIALIZE', state))
      );
      if (matMainCard && bot.hand.length <= 4) {
        const cost = calculateEffectiveCost(bot, matMainCard, 'MATERIALIZE', state);
        const fmIds = this.pickFloatingMemory(state, bot, cost);
        const res = GameEngine.materializeCard(state, bot.id, matMainCard.instanceId, [], fmIds);
        if (res.ok) {
          this.think(state, arch, `主階段從物質牌組發動「${matMainCard.nameZh}」補充資源！`);
          return true;
        }
      }

      // 5e. Play best card on curve (Archetype-weighted scoring + smart Reservable/Imbue payment!)
      const playable = this.findBestPlayableCard(state, bot, opp, arch, false);
      if (playable && this.tryPlayCardSmart(state, bot, opp, playable, arch, false)) {
        return true;
      }

      // 5f. Declare Smart Attacks (Clear threats / Push face / Wield strongest Weapon!)
      if (state.turnNumber > 1 && this.trySmartAttack(state, bot, opp, arch, false)) {
        return true;
      }
    }

    // 6. Default: Pass Priority
    GameEngine.passPriority(state, botId);
    return true;
  }

  // ==================== SMART STACK COUNTERPLAY ====================

  private static tryReactToStack(
    state: GameState,
    bot: PlayerState,
    opp: PlayerState,
    arch: BotArchetype
  ): boolean {
    const top = state.stack[state.stack.length - 1];
    if (!top || top.controllerId === bot.id) return false;
    if (top.cardSnapshot && hasKeyword(top.cardSnapshot, 'Interdiction')) return false;

    // 1. Guo Jia Lv.2 Lineage Release: protect Fatestone / Fatebound targets immediately!
    const champ = bot.field.find((c) => c.instanceId === bot.championInstanceId);
    if (champ) {
      const champAb = getActivatedAbility(champ, bot, state);
      if (champAb?.costType === 'LINEAGE_RELEASE' && champAb.lineageReleaseCard?.slug === 'guo-jia-blessed-scion') {
        const targetsMyFatestone = top.targetIds.some((tid) =>
          bot.field.some(
            (f) =>
              f.instanceId === tid &&
              (f.subtypes.includes('FATESTONE') || f.subtypes.includes('FATEBOUND') || /fatestone/i.test(f.name))
          )
        );
        if (targetsMyFatestone) {
          const res = GameEngine.activateAbility(state, bot.id, champ.instanceId);
          if (res.ok) {
            this.think(state, arch, `發動郭嘉 Lv.2「血脈解放」保護我方命石，反擊對手的 ${top.nameZh}！`);
            return true;
          }
        }
      }
    }

    // Evaluate whether opposing stack item is worth countering
    const oppCost = top.cardSnapshot?.costReserve ?? top.cardSnapshot?.costMemory ?? 0;
    const isHighThreat =
      top.kind === 'MATERIALIZE' ||
      oppCost >= 2 ||
      Boolean(top.cardSnapshot?.types.includes('ALLY')) ||
      Boolean(top.cardSnapshot?.types.includes('ATTACK')) ||
      /destroy|banish|deal \d+ damage|negate|materialize|draw two|draw three/i.test(top.cardSnapshot?.effect ?? '');

    if (!isHighThreat) return false;

    // 2. Diao Chan opponent-turn Inherited Effect: cast Reaction Negate from Memory using glimmer counters!
    if (
      state.activePlayerId !== bot.id &&
      champ &&
      !champ.rested &&
      (champ.slug === 'diao-chan-enchantress' || champ.lineage?.includes('Diao Chan, Enchantress'))
    ) {
      const glim = champ.counters['glimmer'] ?? 0;
      const memNegate = bot.memory.find(
        (c) =>
          NEGATE_SLUGS.has(c.slug) &&
          c.subtypes.includes('SPELL') &&
          calculateEffectiveCost(bot, c, 'PLAY_CARD', state) <= glim
      );
      if (memNegate) {
        const res = GameEngine.activateAbility(state, bot.id, champ.instanceId);
        if (res.ok) {
          this.think(state, arch, `貂蟬橫置消耗微光指示物，準備從記憶區施放「${memNegate.nameZh}」反擊 ${top.nameZh}！`);
          return true;
        }
      }
    }

    // 3. Fast Negate card from Hand
    for (const card of bot.hand) {
      if (!NEGATE_SLUGS.has(card.slug)) continue;
      if (!card.speed && !hasKeyword(card, 'Fast Activation')) continue;
      if (!hasEnabledElements(bot, card).ok) continue;
      // Check Annul Spell / Frozen Dismissal / Engulf / Incapacitate type restrictions
      if (card.slug === 'annul-spell' && !top.cardSnapshot?.subtypes.includes('SPELL')) continue;
      if (card.slug === 'frozen-dismissal' && !top.cardSnapshot?.types.includes('ALLY')) continue;
      if (card.slug === 'incapacitate' && !top.cardSnapshot?.types.includes('ACTION')) continue;
      if (card.slug === 'regal-expulsion' && top.kind !== 'MATERIALIZE') continue;
      if ((card.slug === 'engulf' || card.slug === 'chains-of-absolution') && top.cardSnapshot?.types.includes('ATTACK')) continue;
      if (card.slug === 'glimmering-refusal') {
        const phanCnt = bot.field.filter((f) => f.types.includes('PHANTASIA')).length;
        if (phanCnt === 0) continue; // Don't waste Glimmering Refusal for X=0!
      }
      const pay = this.buildSmartPayment(state, bot, card);
      if (!pay) continue;
      const res = GameEngine.playCard(
        state,
        bot.id,
        card.instanceId,
        pay.handIds,
        pay.kindleIds,
        [],
        pay.reservableIds
      );
      if (res.ok) {
        this.think(state, arch, `偵測到關鍵威脅「${top.nameZh}」，立即打出「${card.nameZh}」進行反擊！`);
        return true;
      }
    }

    return false;
  }

  // ==================== SMART COMBAT DEFENSE ====================

  private static tryDefendCombat(
    state: GameState,
    bot: PlayerState,
    opp: PlayerState,
    arch: BotArchetype
  ): boolean {
    const combat = state.combat;
    if (!combat) return false;
    const attacker = GameEngine.findCardAnywhere(state, combat.attackerInstanceId)?.card;
    const weapon = combat.weaponInstanceId
      ? GameEngine.findCardAnywhere(state, combat.weaponInstanceId)?.card
      : undefined;
    const atkCard = combat.attackCard;
    if (!attacker) return false;

    const incomingPower =
      Math.max(0, (attacker.power ?? 0) + attacker.powerMod) +
      (weapon ? Math.max(0, (weapon.power ?? 0) + weapon.powerMod + (weapon.counters['buff'] ?? 0)) : 0) +
      (atkCard ? Math.max(0, (atkCard.power ?? 0) + atkCard.powerMod) : 0);

    const target = bot.field.find((u) => u.instanceId === (combat.interceptorInstanceId ?? combat.targetInstanceId));
    const botChamp = bot.field.find((c) => c.instanceId === bot.championInstanceId);
    const champLifeLeft = botChamp ? (botChamp.life ?? 15) + botChamp.lifeMod - botChamp.damage : 15;
    const isTargetingChamp = target?.instanceId === bot.championInstanceId;
    const isThreatening = incomingPower >= 3 || (isTargetingChamp && incomingPower >= champLifeLeft - 3);

    // 1. Fast Combat Tricks (Cyclonic Fatestone suppress attacker, Resolute Stand / Imperial Countermeasure prevent damage, Freeze Stiff / Aenean Frozen Shunt)
    if (isThreatening) {
      for (const card of bot.hand) {
        if (!COMBAT_TRICK_SLUGS.has(card.slug)) continue;
        if (!card.speed && !hasKeyword(card, 'Fast Activation')) continue;
        if (!hasEnabledElements(bot, card).ok) continue;
        const pay = this.buildSmartPayment(state, bot, card);
        if (!pay) continue;
        const tids =
          card.slug === 'cyclonic-fatestone' || card.slug === 'freeze-stiff'
            ? attacker.types.includes('ALLY')
              ? [attacker.instanceId]
              : []
            : target
              ? [target.instanceId]
              : [];
        if ((card.slug === 'cyclonic-fatestone' || card.slug === 'freeze-stiff') && tids.length === 0) continue;
        const res = GameEngine.playCard(
          state,
          bot.id,
          card.instanceId,
          pay.handIds,
          pay.kindleIds,
          tids,
          pay.reservableIds
        );
        if (res.ok) {
          this.think(state, arch, `面對 ${incomingPower} 點進攻，使用「${card.nameZh}」化解危機！`);
          return true;
        }
      }
    }

    // 2. Smart Intercept (protect Champion from lethal/heavy hits OR take favorable trades!)
    if (
      !combat.interceptorInstanceId &&
      isTargetingChamp &&
      !combat.isCleave &&
      !hasKeyword(attacker, 'Unblockable') &&
      !hasKeyword(attacker, 'Cleave')
    ) {
      const interceptors = bot.field.filter(
        (u) =>
          !u.rested &&
          u.types.includes('ALLY') &&
          hasKeyword(u, 'Intercept') &&
          GameEngine.checkPrideObeys(bot, u).ok
      );
      if (interceptors.length > 0) {
        // Rank interceptors: prefer one that survives OR kills attacker, or cheapest chump-blocker if lethal
        const scored = interceptors
          .map((ic) => {
            const icLife = (ic.life ?? 1) + ic.lifeMod - ic.damage;
            const icPwr = (ic.power ?? 0) + ic.powerMod;
            const atkLife = (attacker.life ?? 10) + attacker.lifeMod - attacker.damage;
            const survives = icLife > incomingPower;
            const killsAttacker = attacker.types.includes('ALLY') && icPwr >= atkLife;
            const shouldBlock = incomingPower >= champLifeLeft || incomingPower >= 3 || survives || killsAttacker;
            let score = 0;
            if (survives) score += 50;
            if (killsAttacker) score += 40;
            score -= (ic.power ?? 0) * 3; // prefer preserving higher-power allies if chump blocking
            return { ic, shouldBlock, score };
          })
          .filter((x) => x.shouldBlock)
          .sort((a, b) => b.score - a.score);

        if (scored[0]) {
          const res = GameEngine.declareIntercept(state, bot.id, scored[0].ic.instanceId);
          if (res.ok) {
            this.think(
              state,
              arch,
              `指派「${scored[0].ic.nameZh}」攔截 ${attacker.nameZh} 的 ${incomingPower} 點攻擊，守護英雄血量！`
            );
            return true;
          }
        }
      }
    }

    return false;
  }

  // ==================== SMART MATERIALIZE CURVE ====================

  private static trySmartMaterialize(
    state: GameState,
    bot: PlayerState,
    _opp: PlayerState,
    arch: BotArchetype
  ): boolean {
    const currentChamp = bot.field.find((c) => c.instanceId === bot.championInstanceId);
    const currentLevel = currentChamp?.level ?? 0;

    // 1. Return Preserved card if hand is very low (free card advantage!)
    const preserved = bot.materialDeck.find((c) => c.preserved);
    if (preserved && bot.hand.length <= 2) {
      const res = GameEngine.materializeCard(state, bot.id, preserved.instanceId);
      if (res.ok) {
        this.think(state, arch, `手牌緊張，回收已保存的「${preserved.nameZh}」補充戰力！`);
        return true;
      }
    }

    // 2. Priority A: Level up Champion to unlock advanced elements & higher Efficiency!
    const nextChamp = bot.materialDeck.find(
      (c) => c.types.includes('CHAMPION') && (c.level ?? 1) === currentLevel + 1
    );
    if (nextChamp) {
      const cost = calculateEffectiveCost(bot, nextChamp, 'MATERIALIZE', state);
      if (this.canPayMemory(state, bot, cost)) {
        const fmIds = this.pickFloatingMemory(state, bot, cost);
        const res = GameEngine.materializeCard(state, bot.id, nextChamp.instanceId, [], fmIds);
        if (res.ok) {
          this.think(state, arch, `推進等級曲線：物質化 Lv.${nextChamp.level}「${nextChamp.nameZh}」！`);
          return true;
        }
      }
    }

    // 3. Priority B: Archetype-ranked Regalia / Weapon / Item
    const candidates = bot.materialDeck
      .filter((c) => !c.types.includes('CHAMPION') && !c.preserved && hasEnabledElements(bot, c).ok)
      .map((c) => {
        const cost = calculateEffectiveCost(bot, c, 'MATERIALIZE', state);
        let score = 15 - cost * 2;
        if (c.slug === 'crystalline-mirror' || c.slug === 'incandescent-reliquary' || c.slug === 'quicksilver-grail') score += 35;
        if (c.slug === 'portentous-tanggu' || c.slug === 'fabled-azurite-fatestone' || c.slug === 'fabled-emerald-fatestone') score += 30;
        if (c.slug === 'enfeebling-orb' || c.slug === 'censer-of-restful-peace') score += 22;
        if (c.types.includes('WEAPON')) {
          const hasWeapon = bot.field.some((f) => f.types.includes('WEAPON'));
          score += hasWeapon ? 5 : (arch === 'LORRAINE' || arch === 'CIEL' || arch === 'TONORIS' ? 40 : 25);
        }
        if (c.slug === 'lost-providence') score -= 10; // Can activate in Main Phase anyway
        return { card: c, cost, score };
      })
      .filter((x) => this.canPayMemory(state, bot, x.cost))
      .sort((a, b) => b.score - a.score);

    for (const pick of candidates) {
      const fmIds = this.pickFloatingMemory(state, bot, pick.cost);
      const res = GameEngine.materializeCard(state, bot.id, pick.card.instanceId, [], fmIds);
      if (res.ok) {
        this.think(state, arch, `物質化核心王權「${pick.card.nameZh}」強化場面！`);
        return true;
      }
    }

    return false;
  }

  // ==================== SMART FIELD ABILITIES ====================

  private static trySmartFieldAbility(
    state: GameState,
    bot: PlayerState,
    opp: PlayerState,
    arch: BotArchetype
  ): boolean {
    for (const unit of [...bot.field]) {
      const ab = getActivatedAbility(unit, bot, state);
      if (!ab) continue;
      if (ab.costType === 'LINEAGE_RELEASE') {
        // Trigger non-negate Lineage Release (e.g. Serene Spirit Recover 6 when damaged >= 6, Diana materialize Gun)
        if (/\bnegate\b/i.test(ab.effectClause)) continue;
        if (/spirit-of-serene/i.test(ab.lineageReleaseCard?.slug ?? '') && unit.damage < 6) continue;
        const res = GameEngine.activateAbility(state, bot.id, unit.instanceId);
        if (res.ok) {
          this.think(state, arch, `發動血脈解放「${ab.lineageReleaseCard?.nameZh}」！`);
          return true;
        }
        continue;
      }
      if (ab.effectClause === 'DIAO_CHAN_MEMORY_SPELL') continue; // Opponent turn only
      if (ab.requiresRest && unit.rested) continue;
      if (ab.requiredCounter) {
        const ch = bot.field.find((c) => c.instanceId === bot.championInstanceId);
        if ((ch?.counters[ab.requiredCounter.type] ?? 0) < ab.requiredCounter.count) continue;
      }

      // Evaluate strategic timing for banish/sacrifice abilities
      if (unit.slug === 'enfeebling-orb' && opp.hand.length < 2) continue;
      if (unit.slug === 'tariff-ring') continue; // Only useful on opp recollection

      const pay = ab.reserveCost > 0 ? this.buildSmartPaymentForCost(state, bot, ab.reserveCost, unit.instanceId) : { handIds: [], reservableIds: [], kindleIds: [] };
      if (!pay) continue;

      const abReq = getTargetRequirement(ab.effectClause, 'ACTIVATE_ABILITY');
      const targetIds = abReq.needsTarget
        ? this.pickTargetsForText(ab.effectClause, /\bAs a Spell\b/i.test(ab.effectClause), bot, opp, state, unit.instanceId, 'ACTIVATE_ABILITY')
        : [];
      if (abReq.needsTarget && abReq.required && targetIds.length === 0) continue;

      const res = GameEngine.activateAbility(
        state,
        bot.id,
        unit.instanceId,
        targetIds,
        pay.handIds,
        pay.reservableIds
      );
      if (res.ok) {
        this.think(state, arch, `啟動「${unit.nameZh}」主動異能擴大優勢！`);
        return true;
      }
    }
    return false;
  }

  private static tryOpponentTurnValue(
    state: GameState,
    bot: PlayerState,
    opp: PlayerState,
    arch: BotArchetype
  ): boolean {
    // Diao Chan opponent-turn end-of-turn Reaction Spell value (e.g. Shimmering Refraction burn!)
    const champ = bot.field.find((c) => c.instanceId === bot.championInstanceId);
    if (
      champ &&
      !champ.rested &&
      (champ.slug === 'diao-chan-enchantress' || champ.lineage?.includes('Diao Chan, Enchantress'))
    ) {
      const glim = champ.counters['glimmer'] ?? 0;
      const burnSpell = bot.memory.find(
        (c) =>
          (c.slug === 'shimmering-refraction' || /deal (?:\d+|X) damage/i.test(c.effect ?? '')) &&
          (c.speed || c.subtypes.includes('REACTION')) &&
          c.subtypes.includes('SPELL') &&
          calculateEffectiveCost(bot, c, 'PLAY_CARD', state) <= glim
      );
      if (burnSpell) {
        const res = GameEngine.activateAbility(state, bot.id, champ.instanceId);
        if (res.ok) {
          this.think(state, arch, `趁對手回合結束前，發動貂蟬異能從記憶區施放「${burnSpell.nameZh}」消耗對手血量！`);
          return true;
        }
      }
    }
    return false;
  }

  // ==================== SMART MAIN-PHASE CARD PLAY & SEQUENCING ====================

  private static findBestPlayableCard(
    state: GameState,
    bot: PlayerState,
    opp: PlayerState,
    arch: BotArchetype,
    lethalOnly: boolean
  ): CardInstance | null {
    const botChamp = bot.field.find((c) => c.instanceId === bot.championInstanceId);
    const botAllies = bot.field.filter((u) => u.types.includes('ALLY'));
    const oppAllies = opp.field.filter((u) => u.types.includes('ALLY'));
    const awakeAttackers = bot.field.filter(
      (u) => (u.types.includes('ALLY') || u.types.includes('CHAMPION')) && !u.rested
    );

    const playablePool: CardInstance[] = [
      ...bot.hand,
      ...bot.banishment.filter((c) => c.playableFromBanishment),
    ];

    const scored: Array<{ card: CardInstance; score: number }> = [];
    for (const card of playablePool) {
      // Never waste pure Negates or Combat-Defend tricks proactively on empty stack!
      if (NEGATE_SLUGS.has(card.slug)) continue;
      if (card.slug === 'resolute-stand' || card.slug === 'imperial-countermeasure' || card.slug === 'cyclonic-fatestone' || card.slug === 'aenean-frozen-shunt') continue;
      // Don't play Lavastorm when Bot has more allies than opponent!
      if (card.slug === 'lavastorm' && botAllies.length >= oppAllies.length) continue;
      if (card.types.includes('ATTACK') && state.turnNumber === 1) continue;
      if (!hasEnabledElements(bot, card).ok) continue;

      // Check Class Locked & Level Locked
      if (hasKeyword(card, 'Class Locked') && !matchesClassBonus(bot, card)) continue;
      const lvLock = (card.effect ?? '').match(/Level Locked (\d+)/i);
      if (lvLock && (botChamp?.level ?? 0) < parseInt(lvLock[1], 10)) continue;

      const pay = this.buildSmartPayment(state, bot, card);
      if (!pay) continue;

      const req = getTargetRequirement(card.effect, 'PLAY_CARD');
      if (req.needsTarget && req.required) {
        const t = this.pickTargetsForCard(card, bot, opp, state);
        if (t.length === 0) continue;
      }

      const cost = calculateEffectiveCost(bot, card, 'PLAY_CARD', state);
      const eff = (card.effect ?? '').toLowerCase();
      const isBurnOrAttack =
        card.types.includes('ATTACK') || /deal (?:\d+|x) damage/i.test(eff);
      const isBuff = /gets? \+\d+ power|gains? \+\d+ power|buff counter|empower \d+/i.test(eff);

      if (lethalOnly && !isBurnOrAttack && !isBuff) continue;

      let score = 15 - cost * 2;

      // Playable from Banishment (e.g. Seiryuu's Arcane Blast) -> high priority!
      if (card.playableFromBanishment) score += 35;

      // Buffs & Empower BEFORE attacks/spells!
      if (isBuff && (awakeAttackers.length > 0 || bot.hand.some((h) => h.subtypes.includes('SPELL')))) {
        score += lethalOnly ? 60 : 28;
      }

      // Draw / Ramp / Materialize accelerators early
      if (/materialize a card/i.test(eff)) score += 32;
      if (card.slug === 'dungeon-guide' && bot.memory.length >= 2) score += 38;
      if (card.slug === 'angelic-channeling' && (botChamp?.level ?? 0) < 3) score += 34;
      if (/draw (?:two|three|2|3)/i.test(eff) || card.slug === 'creative-shock' || card.slug === 'scout-the-land' || card.slug === 'rictus-tiding') {
        score += bot.hand.length <= 4 ? 26 : 16;
      }

      // Allies & Phantasias build board presence
      if (card.types.includes('ALLY')) {
        score += 24 + (card.power ?? 0) * 3;
        if (card.slug === 'dream-fairy' && oppAllies.length > 0) score += 20;
        if (card.slug === 'seiryuu-azure-dragon' || card.slug === 'geldus-terror-of-dorumegia' || card.slug === 'avatar-of-byakko') score += 22;
      }
      if (card.types.includes('PHANTASIA')) {
        score += arch === 'DIAO_CHAN' ? 34 : 20;
        if (hasEffectiveReservable(bot, card)) score += 8;
        if (card.slug === 'jianyu-fates-premonition' || card.slug === 'stifling-gyre') score += 16;
      }
      if (card.types.includes('ATTACK')) {
        score += (card.power ?? 0) * 6 + (lethalOnly ? 45 : 22);
      }
      if (isBurnOrAttack && !card.types.includes('ATTACK')) {
        score += lethalOnly ? 50 : 20;
      }
      if (card.slug === 'lavastorm' && oppAllies.length >= 2 && oppAllies.length > botAllies.length) {
        score += 45;
      }

      // Bonus for matching Class Bonus or Imbue readiness
      if (matchesClassBonus(bot, card) && /class bonus/i.test(eff)) score += 8;
      if (pay.reservableIds.length > 0) score += pay.reservableIds.length * 6; // Free tempo via Reservable!

      scored.push({ card, score });
    }

    scored.sort((a, b) => b.score - a.score);
    return scored[0]?.card ?? null;
  }

  private static tryPlayCardSmart(
    state: GameState,
    bot: PlayerState,
    opp: PlayerState,
    card: CardInstance,
    arch: BotArchetype,
    isLethalMode: boolean
  ): boolean {
    const pay = this.buildSmartPayment(state, bot, card);
    if (!pay) return false;
    const targetIds = this.pickTargetsForCard(card, bot, opp, state);
    const res = GameEngine.playCard(
      state,
      bot.id,
      card.instanceId,
      pay.handIds,
      pay.kindleIds,
      targetIds,
      pay.reservableIds
    );
    if (res.ok) {
      const resNote = pay.reservableIds.length > 0 ? `（橫置 ${pay.reservableIds.length} 個 Reservable 省手牌）` : '';
      this.think(
        state,
        arch,
        isLethalMode
          ? `🎯 斬殺連招：打出「${card.nameZh}」${resNote}！`
          : `依套路節奏打出「${card.nameZh}」${resNote}。`
      );
      return true;
    }
    return false;
  }

  // ==================== SMART LETHAL & COMBAT PLANNER ====================

  private static checkLethalAvailable(
    state: GameState,
    bot: PlayerState,
    opp: PlayerState
  ): { isLethal: boolean; totalDamage: number; oppLifeLeft: number } {
    const oppChamp = opp.field.find((c) => c.instanceId === opp.championInstanceId);
    if (!oppChamp) return { isLethal: false, totalDamage: 0, oppLifeLeft: 99 };
    const oppLifeLeft = Math.max(0, (oppChamp.life ?? 15) + oppChamp.lifeMod - oppChamp.damage);

    const bestWeapon = this.getBestWeapon(bot);
    let totalDamage = 0;
    for (const u of bot.field) {
      if (u.rested) continue;
      if (!u.types.includes('ALLY') && !u.types.includes('CHAMPION')) continue;
      if (!GameEngine.checkPrideObeys(bot, u).ok) continue;
      const wPwr = u.types.includes('CHAMPION') && bestWeapon
        ? Math.max(0, (bestWeapon.power ?? 0) + bestWeapon.powerMod + (bestWeapon.counters['buff'] ?? 0))
        : 0;
      const rMatch = u.distant ? (u.effect ?? '').replace(/\*\*/g, '').match(/\bRanged (\d+)\b/i) : null;
      const rPwr = rMatch ? parseInt(rMatch[1], 10) : 0;
      totalDamage += Math.max(0, (u.power ?? 0) + u.powerMod) + wPwr + rPwr;
    }

    // Account for awake opponent Taunt/Intercept blockers
    const blockerCount = opp.field.filter(
      (u) => !u.rested && u.types.includes('ALLY') && (hasKeyword(u, 'Taunt') || hasKeyword(u, 'Intercept'))
    ).length;
    const isLethal = totalDamage >= oppLifeLeft && (blockerCount === 0 || totalDamage >= oppLifeLeft + blockerCount * 3);
    return { isLethal, totalDamage, oppLifeLeft };
  }

  private static getBestWeapon(bot: PlayerState): CardInstance | null {
    const weapons = bot.field
      .filter(
        (u) =>
          u.types.includes('WEAPON') &&
          (u.durability === null || (u.counters['durability'] ?? u.durability) > 0)
      )
      .sort(
        (a, b) =>
          ((b.power ?? 0) + b.powerMod + (b.counters['buff'] ?? 0)) -
          ((a.power ?? 0) + a.powerMod + (a.counters['buff'] ?? 0))
      );
    return weapons[0] ?? null;
  }

  private static trySmartAttack(
    state: GameState,
    bot: PlayerState,
    opp: PlayerState,
    arch: BotArchetype,
    lethalMode: boolean
  ): boolean {
    const bestWeapon = this.getBestWeapon(bot);
    const attackers = bot.field
      .filter((u) => {
        if (u.rested) return false;
        if (!u.types.includes('CHAMPION') && !u.types.includes('ALLY')) return false;
        if (!GameEngine.checkPrideObeys(bot, u).ok) return false;
        const pwr =
          (u.power ?? 0) +
          u.powerMod +
          (u.types.includes('CHAMPION') && bestWeapon
            ? (bestWeapon.power ?? 0) + bestWeapon.powerMod + (bestWeapon.counters['buff'] ?? 0)
            : 0);
        return pwr > 0;
      })
      .sort((a, b) => {
        // Attack with Seiryuu / Cleave / On Attack value units first, then smallest attacker to clear Intercepts!
        const aPri = a.slug === 'seiryuu-azure-dragon' ? 100 : hasKeyword(a, 'Cleave') ? 80 : 10 - (a.power ?? 0);
        const bPri = b.slug === 'seiryuu-azure-dragon' ? 100 : hasKeyword(b, 'Cleave') ? 80 : 10 - (b.power ?? 0);
        return bPri - aPri;
      });

    for (const attacker of attackers) {
      const useWeapon = attacker.types.includes('CHAMPION') ? bestWeapon : null;
      const target = this.pickSmartAttackTarget(state, attacker, useWeapon, opp, lethalMode);
      if (!target) continue;
      const res = GameEngine.declareAttack(
        state,
        bot.id,
        attacker.instanceId,
        target.instanceId,
        useWeapon?.instanceId
      );
      if (res.ok) {
        this.think(
          state,
          arch,
          lethalMode
            ? `⚔️ 斬殺總攻！${attacker.nameZh}${useWeapon ? `揮舞「${useWeapon.nameZh}」` : ''}直取 ${target.nameZh}！`
            : `⚔️ ${attacker.nameZh}${useWeapon ? `裝備「${useWeapon.nameZh}」` : ''}攻擊 ${target.nameZh}！`
        );
        return true;
      }
    }
    return false;
  }

  private static pickSmartAttackTarget(
    state: GameState,
    attacker: CardInstance,
    weapon: CardInstance | null,
    opp: PlayerState,
    lethalMode: boolean
  ): CardInstance | null {
    const hasTS = hasKeyword(attacker, 'True Sight') || (weapon ? hasKeyword(weapon, 'True Sight') : false);
    const ignoresTaunt =
      hasKeyword(attacker, 'Taunt') ||
      hasTS ||
      hasKeyword(attacker, 'Unblockable') ||
      (weapon ? hasKeyword(weapon, 'Unblockable') : false);

    const validTargets = opp.field.filter(
      (u) =>
        (u.types.includes('CHAMPION') || u.types.includes('ALLY')) &&
        !hasEffectiveOmnishroud(u) &&
        (!hasEffectiveStealth(state, u) || hasTS)
    );
    if (validTargets.length === 0) return null;

    // Must attack awake Taunt unless bypassing Taunt
    const awakeTaunts = validTargets.filter(
      (u) =>
        !u.rested &&
        (hasKeyword(u, 'Taunt') || (u.grantedTauntUntilTurn !== undefined && u.grantedTauntUntilTurn >= state.turnNumber))
    );
    if (awakeTaunts.length > 0 && !ignoresTaunt) {
      return awakeTaunts[0];
    }

    const oppChamp = validTargets.find((u) => u.types.includes('CHAMPION')) ?? null;
    if (lethalMode && oppChamp) return oppChamp;

    // Evaluate favorable value trades against dangerous opposing Allies (especially rested ones that can't retaliate!)
    const atkPwr =
      (attacker.power ?? 0) +
      attacker.powerMod +
      (weapon ? (weapon.power ?? 0) + weapon.powerMod + (weapon.counters['buff'] ?? 0) : 0);
    const atkLife = (attacker.life ?? 15) + attacker.lifeMod - attacker.damage;

    const killableAllies = validTargets
      .filter((u) => {
        if (!u.types.includes('ALLY')) return false;
        const uLife = (u.life ?? 1) + u.lifeMod - u.damage;
        const uRetaliates = !u.rested || hasKeyword(u, 'Steadfast');
        const uPwr = uRetaliates ? (u.power ?? 0) + u.powerMod : 0;
        const isDangerous = (u.power ?? 0) >= 3 || hasKeyword(u, 'Intercept') || hasKeyword(u, 'Taunt');
        const favorable = atkPwr >= uLife && (attacker.types.includes('CHAMPION') ? uPwr <= 2 : uPwr < atkLife);
        return favorable && (u.rested || isDangerous);
      })
      .sort((a, b) => (b.power ?? 0) - (a.power ?? 0));

    if (killableAllies[0]) return killableAllies[0];
    return oppChamp ?? validTargets[0];
  }

  // ==================== SMART PAYMENT ENGINE ====================

  private static canPayMemory(state: GameState, bot: PlayerState, required: number): boolean {
    const fm = this.pickFloatingMemory(state, bot, required);
    return bot.memory.length + fm.length >= required;
  }

  private static pickFloatingMemory(state: GameState, bot: PlayerState, required: number): string[] {
    if (required <= 0) return [];
    const censerActive = state.playerOrder.some((pid) =>
      state.players[pid].field.some((f) => f.slug === 'censer-of-restful-peace')
    );
    if (censerActive) return [];
    return bot.graveyard
      .filter((c) => hasKeyword(c, 'Floating Memory'))
      .slice(0, required)
      .map((c) => c.instanceId);
  }

  private static buildSmartPayment(
    state: GameState,
    bot: PlayerState,
    card: CardInstance
  ): { handIds: string[]; reservableIds: string[]; kindleIds: string[] } | null {
    const cost = calculateEffectiveCost(bot, card, 'PLAY_CARD', state);
    const imbueMatch = (card.effect ?? '').replace(/\*\*/g, '').match(/\bImbue (\d+)\b/i);
    const imbueElements = imbueMatch ? card.elements : undefined;
    const kindleLimit = getKindleLimit(card);
    return this.buildSmartPaymentForCost(state, bot, cost, card.instanceId, imbueElements, kindleLimit);
  }

  private static buildSmartPaymentForCost(
    _state: GameState,
    bot: PlayerState,
    cost: number,
    excludeInstanceId: string,
    preferElements?: string[],
    kindleLimit = 0
  ): { handIds: string[]; reservableIds: string[]; kindleIds: string[] } | null {
    if (cost <= 0) return { handIds: [], reservableIds: [], kindleIds: [] };

    let remaining = cost;
    const reservableIds: string[] = [];
    const kindleIds: string[] = [];

    // 1. Unless card wants Imbue hand cards, use awake Reservable objects FIRST (free mana!)
    if (!preferElements) {
      const awakeRes = bot.field.filter(
        (f) => !f.rested && f.instanceId !== excludeInstanceId && hasEffectiveReservable(bot, f)
      );
      for (const r of awakeRes) {
        if (remaining <= 0) break;
        reservableIds.push(r.instanceId);
        remaining--;
      }
    }

    // 2. Use Kindle N fire cards in graveyard
    if (remaining > 0 && kindleLimit > 0) {
      const fireGy = bot.graveyard.filter((g) => g.elements.some((e) => e.toUpperCase() === 'FIRE'));
      for (const fg of fireGy.slice(0, kindleLimit)) {
        if (remaining <= 0) break;
        kindleIds.push(fg.instanceId);
        remaining--;
      }
    }

    // 3. Pick hand cards smartly (prefer matching Imbue element -> Floating Memory -> off-curve expensive cards -> spare cards)
    const handPool = bot.hand.filter((c) => c.instanceId !== excludeInstanceId);
    if (handPool.length < remaining) {
      // Fallback: if Imbue didn't have enough hand cards, also tap Reservables!
      if (preferElements) {
        const awakeRes = bot.field.filter(
          (f) => !f.rested && f.instanceId !== excludeInstanceId && hasEffectiveReservable(bot, f)
        );
        for (const r of awakeRes) {
          if (remaining <= handPool.length) break;
          reservableIds.push(r.instanceId);
          remaining--;
        }
      }
      if (handPool.length < remaining) return null;
    }

    const sortedHand = [...handPool].sort((a, b) => {
      const score = (c: CardInstance) => {
        let s = 0;
        if (preferElements && c.elements.some((el) => preferElements.includes(el))) s += 60;
        if (hasKeyword(c, 'Floating Memory')) s += 25;
        if (NEGATE_SLUGS.has(c.slug)) s -= 18; // Keep counterspells in hand!
        if (c.types.includes('ALLY') && (c.costReserve ?? 0) <= 3) s -= 10;
        s += (c.costReserve ?? 0) * 3;
        return s;
      };
      return score(b) - score(a);
    });

    const handIds = sortedHand.slice(0, remaining).map((c) => c.instanceId);
    return { handIds, reservableIds, kindleIds };
  }

  // ==================== SMART TARGET PICKING ====================

  private static pickTargetsForCard(
    card: CardInstance,
    bot: PlayerState,
    opp: PlayerState,
    state: GameState
  ): string[] {
    return this.pickTargetsForText(
      card.effect,
      card.subtypes.includes('SPELL'),
      bot,
      opp,
      state,
      card.instanceId,
      'PLAY_CARD'
    );
  }

  private static pickTargetsForText(
    effectText: string | null | undefined,
    isSpell: boolean,
    bot: PlayerState,
    opp: PlayerState,
    state: GameState,
    sourceId: string,
    mode: 'PLAY_CARD' | 'ACTIVATE_ABILITY'
  ): string[] {
    const req = getTargetRequirement(effectText, mode);
    if (!req.needsTarget) return [];
    const text = (effectText ?? '').toLowerCase();
    const isHarmful =
      /deal (?:\d+|x) damage|gets -\d+ power|destroy target|rest target|banish target|suppress|return target .* memory|fracturize/i.test(text);

    const filterValid = (pl: PlayerState) =>
      pl.field.filter((u) => {
        if (/another target/i.test(text) && u.instanceId === sourceId) return false;
        if (hasEffectiveOmnishroud(u)) return false;
        if (isSpell && hasEffectiveSpellshroud(state, pl, u)) return false;
        if (req.allowedTypes && !req.allowedTypes.some((t) => u.types.includes(t))) return false;
        if (req.maxMemoryCost !== undefined || req.maxReserveCost !== undefined) {
          const okMem = req.maxMemoryCost !== undefined && u.costMemory !== null && u.costMemory <= req.maxMemoryCost;
          const okRes = req.maxReserveCost !== undefined && u.costReserve !== null && u.costReserve <= req.maxReserveCost;
          if (!okMem && !okRes) return false;
        }
        if (req.allyOnly && !u.types.includes('ALLY')) return false;
        if (req.championOnly && !u.types.includes('CHAMPION')) return false;
        if (req.nonChampionOnly && u.types.includes('CHAMPION')) return false;
        if (req.requiredSubtype && !u.subtypes.includes(req.requiredSubtype)) return false;
        return true;
      });

    if (req.controllerFilter === 'OPPONENT' || (isHarmful && req.controllerFilter !== 'SELF')) {
      const validOpp = filterValid(opp).sort((a, b) => {
        // Prioritize highest-power Ally or opponent Champion if lethal burn
        const oppChamp = opp.field.find((c) => c.instanceId === opp.championInstanceId);
        const champLow = oppChamp ? (oppChamp.life ?? 15) - oppChamp.damage <= 5 : false;
        if (champLow && a.types.includes('CHAMPION')) return -1;
        if (champLow && b.types.includes('CHAMPION')) return 1;
        return (b.power ?? 0) - (a.power ?? 0);
      });
      if (validOpp[0]) return [validOpp[0].instanceId];
    }
    if (req.controllerFilter !== 'OPPONENT') {
      const validSelf = filterValid(bot).sort((a, b) => {
        // For buffs: prefer awake Shenju/Beast/highest-power Ally, else Champion
        const score = (u: CardInstance) =>
          (u.subtypes.includes('SHENJU') ? 30 : 0) +
          (!u.rested && u.types.includes('ALLY') ? 20 : 0) +
          (u.power ?? 0) * 4;
        return score(b) - score(a);
      });
      if (validSelf[0]) return [validSelf[0].instanceId];
    }
    return [];
  }

  // ==================== SMART CHOICE / DECKVIEW / NAME-CARD DECISIONS ====================

  private static resolveSmartNameCard(
    state: GameState,
    bot: PlayerState,
    opp: PlayerState,
    arch: BotArchetype
  ): boolean {
    const pnc = bot.pendingNameCard!;
    let pick = '';
    if (pnc.filterType === 'ALLY') {
      const oppAlly =
        opp.graveyard.find((c) => c.types.includes('ALLY')) ??
        opp.field.find((c) => c.types.includes('ALLY'));
      pick = oppAlly?.name ?? 'Dungeon Guide';
    } else {
      const oppArch = this.detectArchetype(opp);
      const oppSeen = opp.graveyard.find((c) => (c.costReserve ?? 0) >= 2) ?? opp.field.find((c) => !c.types.includes('CHAMPION'));
      if (oppArch === 'GUO_JIA') pick = 'Dungeon Guide';
      else if (oppArch === 'DIAO_CHAN') pick = 'Shimmering Refraction';
      else if (oppArch === 'LORRAINE') pick = 'Raised Slash';
      else if (oppArch === 'RAI') pick = 'Arcane Blast';
      else pick = oppSeen?.name ?? 'Arcane Blast';
    }
    GameEngine.resolveNameCard(state, bot.id, pick);
    this.think(state, arch, `針對對手牌組關鍵卡，宣告封鎖「${pick}」！`);
    return true;
  }

  private static resolveSmartChoice(
    state: GameState,
    bot: PlayerState,
    opp: PlayerState,
    arch: BotArchetype
  ): boolean {
    const pc = bot.pendingChoice!;
    const champ = bot.field.find((c) => c.instanceId === bot.championInstanceId);
    const hasOpt = (id: string) => pc.options.some((o) => o.id === id);
    let pick = pc.options[0]?.id ?? 'yes';

    if (pc.slug === 'the-looking-glass-start') {
      pick = 'yes';
    } else if (pc.slug === 'dungeon-guide') {
      const nextLv = (champ?.level ?? 0) + 1;
      const hasNext = bot.materialDeck.some((c) => c.types.includes('CHAMPION') && c.level === nextLv);
      pick = hasNext && bot.memory.length >= 2 ? 'yes' : 'no';
    } else if (pc.slug === 'guo-jia-blessed-scion') {
      const hasFabled = bot.field.some((f) => /fabled-.*-fatestone/.test(f.slug));
      pick = hasFabled && bot.hand.length >= 3 ? 'quest' : 'draw';
    } else if (pc.slug === 'guo-jia-heavens-favored') {
      pick = (champ?.damage ?? 0) >= 6 ? 'recover' : 'quest';
    } else if (pc.slug === 'fabled-azurite-fatestone-end') {
      pick = bot.memory.length > 0 && bot.hand.length < 6 ? 'yes' : 'no';
    } else if (pc.slug === 'seiryuu-azure-dragon-attack') {
      const hasBlast =
        bot.hand.some((c) => c.slug === 'arcane-blast') ||
        bot.banishment.some((c) => c.slug === 'arcane-blast' && c.playableFromBanishment);
      pick = hasBlast ? 'empower' : 'arcane_blast';
    } else if (pc.slug === 'harness-lightning') {
      const hasAwakeAlly = bot.field.some((u) => u.types.includes('ALLY') && !u.rested);
      const hasSpell =
        bot.hand.some((c) => c.subtypes.includes('SPELL')) ||
        bot.banishment.some((c) => c.subtypes.includes('SPELL') && c.playableFromBanishment);
      pick = hasSpell && !hasAwakeAlly ? 'empower' : hasAwakeAlly ? 'buff_ally' : 'empower';
    } else if (pc.slug === 'negate-pay-unless' || pc.slug === 'frostbind-opp') {
      const payCost = typeof pc.payload?.payCost === 'number' ? pc.payload.payCost : 2;
      const awakeRes = bot.field.filter((f) => !f.rested && hasEffectiveReservable(bot, f)).length;
      pick = hasOpt('pay') && (payCost === 0 || payCost <= awakeRes + 1) ? 'pay' : 'negate';
    } else if (pc.slug === 'acquiescing-rejection-opp') {
      pick = bot.hand.length <= 1 ? 'let_draw' : 'negate';
    } else if (pc.slug === 'critical-discard') {
      const baseDmg = typeof pc.payload?.baseDamage === 'number' ? pc.payload.baseDamage : 3;
      const lifeLeft = champ ? (champ.life ?? 15) - champ.damage : 15;
      pick = hasOpt('discard') && (baseDmg * 2 >= lifeLeft || baseDmg >= 4) ? 'discard' : 'double';
    } else if (pc.slug === 'geldus-choice' || pc.slug === 'innervate-agility-choice') {
      const oppArch = this.detectArchetype(opp);
      pick =
        oppArch === 'DIAO_CHAN' || oppArch === 'RAI' || oppArch === 'ARISANNA'
          ? 'spellshroud'
          : hasOpt('taunt')
            ? 'taunt'
            : 'stealth';
    } else if (pc.slug === 'fractal-of-rain-recollection') {
      pick = 'opp';
    }

    if (!hasOpt(pick)) pick = pc.options[0]?.id ?? 'yes';
    GameEngine.resolveChoice(state, bot.id, pick);
    return true;
  }

  private static resolveSmartDeckView(
    state: GameState,
    bot: PlayerState,
    opp: PlayerState,
    arch: BotArchetype
  ): boolean {
    const pdv = bot.pendingDeckView!;

    if (pdv.mode === 'SELECT_CARDS') {
      const maxS = pdv.maxSelect ?? pdv.cards.length;
      const minS = pdv.minSelect ?? 0;

      if (pdv.slug === 'diao-chan-memory-spell') {
        // Prefer Negate when stack has opposing item, otherwise Burn spell!
        const hasOppStack = state.stack.some((s) => s.controllerId !== bot.id);
        const preferred =
          (hasOppStack ? pdv.cards.find((c) => NEGATE_SLUGS.has(c.slug)) : undefined) ??
          pdv.cards.find((c) => /deal (?:\d+|x) damage/i.test(c.effect ?? '')) ??
          pdv.cards[0];
        GameEngine.resolveDeckView(state, bot.id, preferred ? [preferred.instanceId] : [], []);
        return true;
      }

      if (pdv.slug === 'diao-chan-memory-spell-target') {
        // Target opposing Ally or opposing Champion!
        const oppTargets = pdv.cards
          .filter((c) => c.controllerId !== bot.id)
          .sort((a, b) => (a.types.includes('CHAMPION') ? -1 : (b.power ?? 0) - (a.power ?? 0)));
        const pick = oppTargets[0] ?? pdv.cards[0];
        GameEngine.resolveDeckView(state, bot.id, pick ? [pick.instanceId] : [], []);
        return true;
      }

      if (pdv.slug === 'return-to-the-archive') {
        // Only sacrifice low-value expendable regalia (NOT Fabled Fatestones or Crystalline Mirror!)
        const expendable = pdv.cards.find(
          (c) => !/fabled-|crystalline-mirror|the-looking-glass/.test(c.slug)
        );
        GameEngine.resolveDeckView(state, bot.id, expendable ? [expendable.instanceId] : [], []);
        return true;
      }

      if (pdv.slug === 'negate-pay-select') {
        // Prefer resting Reservables first, then worst hand cards!
        const sorted = [...pdv.cards].sort((a, b) => {
          if (a.zone === 'field' && b.zone !== 'field') return -1;
          if (b.zone === 'field' && a.zone !== 'field') return 1;
          return (b.costReserve ?? 0) - (a.costReserve ?? 0);
        });
        GameEngine.resolveDeckView(state, bot.id, sorted.slice(0, maxS).map((c) => c.instanceId), []);
        return true;
      }

      if (pdv.slug === 'enfeebling-orb-opp') {
        // Put Floating Memory or high-cost cards into memory first
        const sorted = [...pdv.cards].sort(
          (a, b) =>
            (hasKeyword(b, 'Floating Memory') ? 20 : 0) +
            (b.costReserve ?? 0) -
            ((hasKeyword(a, 'Floating Memory') ? 20 : 0) + (a.costReserve ?? 0))
        );
        GameEngine.resolveDeckView(state, bot.id, sorted.slice(0, Math.max(minS, maxS)).map((c) => c.instanceId), []);
        return true;
      }

      const ids = pdv.cards.slice(0, maxS).map((c) => c.instanceId);
      GameEngine.resolveDeckView(state, bot.id, ids, []);
      return true;
    }

    if (pdv.mode === 'CHOOSE_ONE_MEMORY') {
      const sorted = [...pdv.cards].sort(
        (a, b) =>
          (hasKeyword(b, 'Floating Memory') ? 15 : 0) +
          (b.subtypes.includes('REACTION') ? 10 : 0) -
          ((hasKeyword(a, 'Floating Memory') ? 15 : 0) + (a.subtypes.includes('REACTION') ? 10 : 0))
      );
      GameEngine.resolveDeckView(state, bot.id, sorted[0] ? [sorted[0].instanceId] : [], []);
      return true;
    }

    // GLIMPSE / TOP_ONLY: keep playable curve cards on top, send off-element bricks to bottom!
    const topIds: string[] = [];
    const bottomIds: string[] = [];
    for (const c of pdv.cards) {
      const canPlaySoon = hasEnabledElements(bot, c).ok && (c.costReserve ?? 0) <= 4;
      if (pdv.mode === 'GLIMPSE' && !canPlaySoon) {
        bottomIds.push(c.instanceId);
      } else {
        topIds.push(c.instanceId);
      }
    }
    GameEngine.resolveDeckView(state, bot.id, topIds, bottomIds);
    if (bottomIds.length > 0) {
      this.think(state, arch, `窺視牌庫頂：保留 ${topIds.length} 張關鍵牌，將 ${bottomIds.length} 張卡手牌移至牌庫底！`);
    }
    return true;
  }
}
