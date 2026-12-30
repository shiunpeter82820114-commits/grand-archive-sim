import type { CardInstance, GameState } from '../types.js';
import { GameEngine } from './gameEngine.js';
import {
  calculateEffectiveCost,
  getActivatedAbility,
  hasEnabledElements,
  hasKeyword,
} from './effectRegistry.js';

export class BotPlayer {
  /**
   * Executes a single legal decision for the Bot when it holds priority.
   * Returns true if an action was performed (or priority passed).
   */
  static step(state: GameState, botId: string): boolean {
    if (state.winnerId || state.priorityPlayerId !== botId) return false;

    const bot = state.players[botId];
    const oppId = state.playerOrder.find((id) => id !== botId);
    const opp = oppId ? state.players[oppId] : null;
    if (!bot || !opp) return false;

    // 0. Resolve any pending Deck View or Choice
    if (bot.pendingChoice) {
      GameEngine.resolveChoice(state, botId, bot.pendingChoice.options[0]?.id ?? 'quest');
      return true;
    }
    if (bot.pendingDeckView) {
      const limit =
        bot.pendingDeckView.mode === 'SELECT_CARDS'
          ? (bot.pendingDeckView.maxSelect ?? bot.pendingDeckView.cards.length)
          : bot.pendingDeckView.cards.length;
      const ids = bot.pendingDeckView.cards.slice(0, limit).map((c) => c.instanceId);
      GameEngine.resolveDeckView(state, botId, ids, []);
      return true;
    }

    const isBotTurn = state.activePlayerId === botId;

    // 1. Combat Defend: Intercept if opponent is attacking Bot's Champion
    if (state.phase === 'COMBAT_DEFEND' && state.combat && !state.combat.interceptorInstanceId) {
      if (state.combat.targetInstanceId === bot.championInstanceId) {
        const interceptor = bot.field.find(
          (u) => !u.rested && u.types.includes('ALLY') && hasKeyword(u, 'Intercept')
        );
        if (interceptor) {
          const res = GameEngine.declareIntercept(state, botId, interceptor.instanceId);
          if (res.ok) return true;
        }
      }
      if (bot.pendingMaterialize > 0) {
        bot.pendingMaterialize = 0; // Cannot afford any material card right now, continue Main Phase
      } else {
        GameEngine.passPriority(state, botId);
        return true;
      }
    }

    // 2. Materialize Phase (or triggered pendingMaterialize from Beseech/etc.)
    if (
      isBotTurn &&
      state.stack.length === 0 &&
      ((state.phase === 'MATERIALIZE' && !bot.materializedThisTurn) || bot.pendingMaterialize > 0)
    ) {
      const currentChamp = bot.field.find((c) => c.instanceId === bot.championInstanceId);
      const currentLevel = currentChamp?.level ?? 0;

      // Priority A: Next level Champion
      const nextChamp = bot.materialDeck.find(
        (c) => c.types.includes('CHAMPION') && (c.level ?? 1) === currentLevel + 1
      );
      if (nextChamp) {
        const cost = calculateEffectiveCost(bot, nextChamp, 'MATERIALIZE');
        if (bot.memory.length >= cost) {
          const res = GameEngine.materializeCard(state, botId, nextChamp.instanceId, [], []);
          if (res.ok) return true;
        }
      }

      // Priority B: Regalia / Weapon / Item (skip if elemental requirements not met!)
      const regalia = bot.materialDeck.find(
        (c) => !c.types.includes('CHAMPION') && hasEnabledElements(bot, c).ok
      );
      if (regalia) {
        const cost = calculateEffectiveCost(bot, regalia, 'MATERIALIZE');
        if (bot.memory.length >= cost) {
          const res = GameEngine.materializeCard(state, botId, regalia.instanceId, [], []);
          if (res.ok) return true;
        }
      }

      if (bot.pendingMaterialize > 0) {
        bot.pendingMaterialize = 0; // Cannot afford any material card right now, continue Main Phase
      } else {
        GameEngine.passPriority(state, botId);
        return true;
      }
    }

    // 3. Main Phase (when stack is empty)
    if (isBotTurn && state.phase === 'MAIN' && state.stack.length === 0) {
      // 3a. Activate field abilities (e.g. Quicksilver Grail: Rest to draw)
      for (const unit of bot.field) {
        if (unit.rested) continue;
        const ab = getActivatedAbility(unit);
        if (ab && ab.costType === 'REST') {
          const res = GameEngine.activateAbility(state, botId, unit.instanceId, []);
          if (res.ok) return true;
        }
      }

      // 3b. Play playable cards from Hand (keep at least 1 card if possible unless cost is 0)
      const playable = this.findBestPlayableCard(bot.hand, bot);
      if (playable) {
        const cost = calculateEffectiveCost(bot, playable, 'PLAY_CARD');
        const costIds = this.pickHandCost(
          bot.hand.filter((c) => c.instanceId !== playable.instanceId),
          cost
        );
        const targetIds = this.pickTargetsForCard(playable, bot, opp);
        const res = GameEngine.playCard(state, botId, playable.instanceId, costIds, [], targetIds);
        if (res.ok) return true;
      }

      // 3c. Declare Attack with an awake unit that has > 0 power (not allowed on Turn 1)
      if (state.turnNumber > 1) {
        const attackers = bot.field.filter(
          (u) =>
            (u.types.includes('CHAMPION') || u.types.includes('ALLY')) &&
            !u.rested &&
            (u.power ?? 0) + u.powerMod > 0
        );
        if (attackers.length > 0) {
          const attacker = attackers[0];
          const target = this.pickAttackTarget(attacker, opp);
          if (target) {
            const res = GameEngine.declareAttack(state, botId, attacker.instanceId, target.instanceId);
            if (res.ok) return true;
          }
        }
      }
    }

    // 4. Default: Pass Priority
    GameEngine.passPriority(state, botId);
    return true;
  }

  private static pickHandCost(candidates: CardInstance[], count: number): string[] {
    if (count <= 0) return [];
    // Prefer paying with higher-cost cards early so cheap plays stay in hand
    const sorted = [...candidates].sort(
      (a, b) => (b.costReserve ?? 0) - (a.costReserve ?? 0)
    );
    return sorted.slice(0, count).map((c) => c.instanceId);
  }

  private static findBestPlayableCard(
    hand: CardInstance[],
    bot: GameState['players'][string]
  ): CardInstance | null {
    const scored: Array<{ card: CardInstance; score: number }> = [];
    for (const card of hand) {
      if (!hasEnabledElements(bot, card).ok) continue;
      const cost = calculateEffectiveCost(bot, card, 'PLAY_CARD');
      if (hand.length - 1 < cost) continue;
      let score = 10 - cost;
      if (card.types.includes('ALLY')) score += 20;
      else if (card.types.includes('WEAPON') || card.types.includes('ITEM')) score += 15;
      else if (card.types.includes('ACTION') || card.types.includes('ATTACK')) score += 12;
      scored.push({ card, score });
    }
    scored.sort((a, b) => b.score - a.score);
    return scored[0]?.card ?? null;
  }

  private static pickTargetsForCard(
    card: CardInstance,
    bot: GameState['players'][string],
    opp: GameState['players'][string]
  ): string[] {
    const text = (card.effect ?? '').toLowerCase();
    const isHarmful = /deal \d+ damage|gets -\d+ power|destroy target|rest target|banish target/i.test(text);

    if (isHarmful) {
      const validOppUnits = opp.field.filter(
        (u) =>
          (u.types.includes('ALLY') || u.types.includes('CHAMPION')) &&
          !hasKeyword(u, 'Spellshroud') &&
          (!hasKeyword(u, 'Stealth') || hasKeyword(card, 'True Sight'))
      );
      const ally = validOppUnits.find((u) => u.types.includes('ALLY'));
      const champ = validOppUnits.find((u) => u.types.includes('CHAMPION'));
      const target = ally ?? champ;
      return target ? [target.instanceId] : [];
    }

    if (bot.championInstanceId) {
      return [bot.championInstanceId];
    }
    return [];
  }

  private static pickAttackTarget(
    attacker: CardInstance,
    opp: GameState['players'][string]
  ): CardInstance | null {
    const hasTrueSight = hasKeyword(attacker, 'True Sight');
    const validTargets = opp.field.filter(
      (u) =>
        (u.types.includes('CHAMPION') || u.types.includes('ALLY')) &&
        (!hasKeyword(u, 'Stealth') || hasTrueSight)
    );
    if (validTargets.length === 0) return null;

    // Must respect Taunt unless attacker has Taunt or True Sight
    const taunts = validTargets.filter((u) => hasKeyword(u, 'Taunt'));
    if (taunts.length > 0 && !hasKeyword(attacker, 'Taunt') && !hasTrueSight) {
      return taunts[0];
    }

    // Prefer opponent Champion if open, otherwise rested Ally
    const champ = validTargets.find((u) => u.types.includes('CHAMPION'));
    return champ ?? validTargets[0];
  }
}
