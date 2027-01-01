import { v4 as uuid } from 'uuid';
import type { WebSocket } from 'ws';
import type { CardInstance, DeckList, GameState, RoomSummary } from '../types.js';
import { STARTER_DECKS } from '../data/starterDecks.js';
import { cardCatalog } from './cardCatalog.js';
import { tcgtwData } from './tcgtwData.js';
import { GameEngine } from '../engine/gameEngine.js';
import { BotPlayer } from '../engine/botPlayer.js';

export interface RoomSeat {
  playerId: string;
  name: string;
  ready: boolean;
  deck: DeckList;
  isBot?: boolean;
}

export interface Room {
  id: string;
  name: string;
  password?: string;
  status: 'WAITING' | 'PLAYING' | 'FINISHED';
  createdAt: string;
  seats: RoomSeat[];
  spectators: Set<string>;
  gameState: GameState | null;
  history?: Array<{ actorId: string; turnNumber: number; state: GameState }>;
  sockets: Map<string, WebSocket>; // playerId -> ws
}

class RoomManager {
  private rooms = new Map<string, Room>();
  private lobbySockets = new Set<WebSocket>();

  registerLobbySocket(ws: WebSocket): void {
    this.lobbySockets.add(ws);
    ws.on('close', () => {
      this.lobbySockets.delete(ws);
    });
  }

  broadcastLobby(): void {
    const payload = JSON.stringify({
      type: 'LOBBY_UPDATE',
      rooms: this.listRooms(),
    });
    for (const ws of this.lobbySockets) {
      if (ws.readyState === 1) {
        ws.send(payload);
      }
    }
  }

  private maskCard(c: CardInstance): CardInstance {
    return {
      ...c,
      slug: 'face-down',
      name: 'Face-down Card',
      nameZh: '蓋牌（無法檢視）',
      types: [],
      subtypes: [],
      classes: [],
      elements: [],
      costMemory: null,
      costReserve: null,
      power: null,
      life: null,
      level: null,
      durability: null,
      speed: false,
      effect: null,
      effectZh: '此牌為對手的隱藏區域蓋牌（規則上覆蓋放置，不可檢視）。',
      imageUrl: '',
    };
  }

  private sanitizeGameStateForPlayer(state: GameState | null, viewerId: string): GameState | null {
    if (!state) return null;
    const cloned = structuredClone(state);
    for (const pid of cloned.playerOrder) {
      if (pid === viewerId) continue;
      const opp = cloned.players[pid];
      if (!opp) continue;
      opp.hand = opp.hand.map((c) => this.maskCard(c));
      opp.memory = opp.memory.map((c) => this.maskCard(c));
      opp.mainDeck = opp.mainDeck.map((c) => this.maskCard(c));
      if (opp.pendingDeckView) {
        opp.pendingDeckView = {
          ...opp.pendingDeckView,
          cards: opp.pendingDeckView.cards.map((c) => this.maskCard(c)),
        };
      }
    }
    return cloned;
  }

  broadcastRoom(room: Room): void {
    const roomMeta = {
      id: room.id,
      name: room.name,
      hasPassword: Boolean(room.password),
      status: room.status,
      seats: room.seats.map((s) => ({
        playerId: s.playerId,
        name: s.name,
        ready: s.ready,
        deckName: s.deck.name,
        isBot: Boolean(s.isBot),
      })),
    };
    for (const [viewerId, ws] of room.sockets.entries()) {
      if (ws.readyState === 1) {
        ws.send(
          JSON.stringify({
            type: 'ROOM_STATE',
            room: roomMeta,
            gameState: this.sanitizeGameStateForPlayer(room.gameState, viewerId),
          })
        );
      }
    }
  }

  listRooms(): RoomSummary[] {
    return Array.from(this.rooms.values()).map((r) => ({
      id: r.id,
      name: r.name,
      hostName: r.seats[0]?.name ?? 'Unknown',
      hasPassword: Boolean(r.password),
      playerCount: r.seats.length,
      maxPlayers: 2,
      spectatorCount: r.spectators.size,
      status: r.status,
      createdAt: r.createdAt,
    }));
  }

  createRoom(name: string, hostId: string, hostName: string, password?: string): Room {
    const id = uuid().slice(0, 8).toUpperCase();
    const room: Room = {
      id,
      name: name.trim() || `${hostName} 的對戰房`,
      password: password?.trim() || undefined,
      status: 'WAITING',
      createdAt: new Date().toISOString(),
      seats: [
        {
          playerId: hostId,
          name: hostName.trim() || 'Player 1',
          ready: false,
          deck: STARTER_DECKS[0],
        },
      ],
      spectators: new Set(),
      gameState: null,
      sockets: new Map(),
    };
    this.rooms.set(id, room);
    this.broadcastLobby();
    return room;
  }

  spectateRoom(
    roomId: string,
    viewerId: string,
    password?: string
  ): { ok: boolean; room?: Room; error?: string } {
    const room = this.getRoom(roomId);
    if (!room) return { ok: false, error: '找不到該對戰房間。' };
    if (room.password && room.password !== password) {
      return { ok: false, error: '房間密碼錯誤。' };
    }
    if (!room.seats.some((s) => s.playerId === viewerId)) {
      room.spectators.add(viewerId);
      this.broadcastLobby();
    }
    return { ok: true, room };
  }

  getRoom(roomId: string): Room | undefined {
    return this.rooms.get(roomId.toUpperCase());
  }

  joinRoom(
    roomId: string,
    playerId: string,
    playerName: string,
    password?: string
  ): { ok: boolean; room?: Room; error?: string } {
    const room = this.getRoom(roomId);
    if (!room) return { ok: false, error: '找不到該對戰房間。' };

    const existing = room.seats.find((s) => s.playerId === playerId);
    if (existing) {
      return { ok: true, room };
    }

    if (room.password && room.password !== password) {
      return { ok: false, error: '房間密碼錯誤。' };
    }

    if (room.seats.length >= 2) {
      return { ok: false, error: '房間人數已滿（2/2）。' };
    }

    room.seats.push({
      playerId,
      name: playerName.trim() || 'Player 2',
      ready: false,
      deck: STARTER_DECKS[1] ?? STARTER_DECKS[0],
    });
    this.broadcastRoom(room);
    this.broadcastLobby();
    return { ok: true, room };
  }

  async addPracticeBot(roomId: string, deck?: DeckList): Promise<{ ok: boolean; error?: string }> {
    const room = this.getRoom(roomId);
    if (!room) return { ok: false, error: 'Room not found.' };
    if (room.seats.length >= 2) return { ok: false, error: '房間已有兩名玩家。' };

    let defaultDeck = deck;
    if (!defaultDeck) {
      const top8 = await tcgtwData.getTop8Decks();
      defaultDeck = top8[0] ?? STARTER_DECKS[1] ?? STARTER_DECKS[0];
    }

    room.seats.push({
      playerId: `bot-${uuid().slice(0, 6)}`,
      name: '電腦對手 (AI Bot)',
      ready: true,
      deck: defaultDeck,
      isBot: true,
    });
    this.broadcastRoom(room);
    this.broadcastLobby();
    return { ok: true };
  }

  setBotDeck(roomId: string, deck: DeckList): { ok: boolean; error?: string } {
    const room = this.getRoom(roomId);
    if (!room) return { ok: false, error: 'Room not found' };
    const botSeat = room.seats.find((s) => s.isBot);
    if (!botSeat) return { ok: false, error: 'No Bot in room' };
    botSeat.deck = deck;
    this.broadcastRoom(room);
    return { ok: true };
  }

  attachSocket(roomId: string, playerId: string, ws: WebSocket): void {
    const room = this.getRoom(roomId);
    if (!room) return;
    room.sockets.set(playerId, ws);
    this.broadcastRoom(room);

    ws.on('close', () => {
      if (room.sockets.get(playerId) === ws) {
        room.sockets.delete(playerId);
      }
    });
  }

  setDeck(roomId: string, playerId: string, deck: DeckList): { ok: boolean; error?: string } {
    const room = this.getRoom(roomId);
    if (!room) return { ok: false, error: 'Room not found' };
    const seat = room.seats.find((s) => s.playerId === playerId);
    if (!seat) return { ok: false, error: 'Seat not found' };
    seat.deck = deck;
    this.broadcastRoom(room);
    return { ok: true };
  }

  async toggleReady(roomId: string, playerId: string): Promise<{ ok: boolean; error?: string }> {
    const room = this.getRoom(roomId);
    if (!room) return { ok: false, error: 'Room not found' };
    const seat = room.seats.find((s) => s.playerId === playerId);
    if (!seat) return { ok: false, error: 'Seat not found' };
    seat.ready = !seat.ready;

    if (room.seats.length === 2 && room.seats.every((s) => s.ready) && room.status === 'WAITING') {
      await this.startGame(room);
    } else {
      this.broadcastRoom(room);
    }
    return { ok: true };
  }

  async startGame(room: Room): Promise<void> {
    // Ensure all cards in both decks are fetched into catalog
    for (const seat of room.seats) {
      for (const entry of [...seat.deck.mainDeck, ...seat.deck.materialDeck]) {
        await cardCatalog.fetchSingleCardIfMissing(entry.slug);
      }
    }

    room.status = 'PLAYING';
    room.history = [];
    room.gameState = GameEngine.createInitialState(
      room.id,
      room.seats.map((s) => ({ id: s.playerId, name: s.name, deck: s.deck })),
      (slug) => cardCatalog.getBySlug(slug)
    );
    this.broadcastRoom(room);
    this.broadcastLobby();
    this.scheduleBotTurn(room);
  }

  private restoreUndoSnapshot(room: Room, requesterId: string, kind: 'ACTION' | 'TURN'): boolean {
    const history = room.history ?? [];
    if (history.length === 0 || !room.gameState) return false;
    let targetIdx = -1;
    if (kind === 'ACTION') {
      for (let i = history.length - 1; i >= 0; i--) {
        if (history[i].actorId === requesterId) {
          targetIdx = i;
          break;
        }
      }
      if (targetIdx < 0) targetIdx = history.length - 1;
    } else {
      const curTurn = room.gameState.turnNumber;
      for (let i = 0; i < history.length; i++) {
        if (history[i].turnNumber === curTurn) {
          targetIdx = i;
          break;
        }
      }
      if (targetIdx < 0) targetIdx = 0;
    }
    const snap = history[targetIdx];
    if (!snap) return false;
    room.history = history.slice(0, targetIdx);
    room.gameState = structuredClone(snap.state);
    room.gameState.undoRequest = null;
    room.status = room.gameState.winnerId ? 'FINISHED' : 'PLAYING';
    GameEngine.addLog(
      room.gameState,
      `Agreed to undo ${kind === 'TURN' ? 'turn' : 'last action'}.`,
      `雙方已同意回復${kind === 'TURN' ? '本回合' : '上一個動作'}！`,
      requesterId
    );
    return true;
  }

  handleGameAction(roomId: string, playerId: string, action: Record<string, unknown>): { ok: boolean; error?: string } {
    const room = this.getRoom(roomId);
    if (!room || !room.gameState) return { ok: false, error: 'Game not active.' };
    if (!room.seats.some((s) => s.playerId === playerId)) {
      return { ok: false, error: '觀戰模式下僅供觀看，無法操作對局。' };
    }

    const state = room.gameState;

    if (action.type === 'RESTART_GAME') {
      if (!room.seats.some((s) => s.playerId === playerId)) {
        return { ok: false, error: '觀戰模式下無法重新開始對局。' };
      }
      this.startGame(room).catch(() => {});
      return { ok: true };
    }

    if (action.type === 'REQUEST_UNDO') {
      const kind = action.kind === 'TURN' ? 'TURN' : 'ACTION';
      if (!room.history || room.history.length === 0) {
        return { ok: false, error: '目前沒有可回復的紀錄。' };
      }
      const hasBot = room.seats.some((s) => s.isBot);
      if (hasBot) {
        const ok = this.restoreUndoSnapshot(room, playerId, kind);
        if (!ok) return { ok: false, error: '無法回復。' };
        this.broadcastRoom(room);
        this.scheduleBotTurn(room);
        return { ok: true };
      }
      const requesterName = state.players[playerId]?.name ?? '玩家';
      state.undoRequest = { requesterId: playerId, requesterName, kind };
      GameEngine.addLog(
        state,
        `${requesterName} requested to undo ${kind === 'TURN' ? 'turn' : 'last action'}.`,
        `${requesterName} 請求回復${kind === 'TURN' ? '本回合' : '上一個動作'}，等待對手同意。`,
        playerId
      );
      this.broadcastRoom(room);
      return { ok: true };
    }

    if (action.type === 'RESPOND_UNDO') {
      if (!state.undoRequest) return { ok: false, error: '目前沒有待處理的回復請求。' };
      const { requesterId, kind } = state.undoRequest;
      if (playerId === requesterId) return { ok: false, error: '請等待對手回覆。' };
      if (action.accept) {
        this.restoreUndoSnapshot(room, requesterId, kind);
      } else {
        state.undoRequest = null;
        GameEngine.addLog(state, 'Undo request declined.', '對手婉拒了回復請求。', playerId);
      }
      this.broadcastRoom(room);
      this.scheduleBotTurn(room);
      return { ok: true };
    }

    if (action.type === 'AUTO_PASS_TURN') {
      const player = state.players[playerId];
      if (!player) return { ok: false, error: 'Player not found.' };
      if (player.pendingChoice || player.pendingDeckView || player.pendingNameCard) {
        return { ok: false, error: '請先完成目前的選擇視窗！' };
      }
      state.autoPassPlayerId = playerId;
      state.autoPassTurnNumber = state.turnNumber;
      GameEngine.addLog(
        state,
        `${player.name} enabled Auto-Pass until next turn.`,
        `${player.name} 開啟一鍵自動讓過（直到下回合開始，若對手使用牌或攻擊將自動中斷）。`,
        playerId
      );
      this.runAutoPassLoop(room);
      this.broadcastRoom(room);
      this.scheduleBotTurn(room);
      return { ok: true };
    }

    if (action.type === 'CANCEL_AUTO_PASS') {
      if (state.autoPassPlayerId === playerId) {
        state.autoPassPlayerId = null;
        state.autoPassTurnNumber = null;
        GameEngine.addLog(
          state,
          `${state.players[playerId]?.name ?? 'Player'} cancelled Auto-Pass.`,
          `${state.players[playerId]?.name ?? '玩家'} 已取消自動讓過。`,
          playerId
        );
        this.broadcastRoom(room);
      }
      return { ok: true };
    }

    const beforeSnapshot = structuredClone(state);
    let result: { ok: boolean; error?: string } = { ok: false, error: 'Unknown action.' };

    switch (action.type) {
      case 'PLAY_CARD':
        result = GameEngine.playCard(
          state,
          playerId,
          String(action.cardInstanceId),
          (action.handCostIds as string[]) ?? [],
          (action.floatingGraveyardIds as string[]) ?? [],
          (action.targetIds as string[]) ?? [],
          (action.reservableIds as string[]) ?? []
        );
        break;
      case 'MATERIALIZE':
        result = GameEngine.materializeCard(
          state,
          playerId,
          String(action.cardInstanceId),
          (action.handCostIds as string[]) ?? [],
          (action.floatingGraveyardIds as string[]) ?? []
        );
        break;
      case 'ATTACK':
        result = GameEngine.declareAttack(
          state,
          playerId,
          String(action.attackerInstanceId),
          String(action.targetInstanceId),
          action.weaponInstanceId ? String(action.weaponInstanceId) : undefined
        );
        break;
      case 'INTERCEPT':
        result = GameEngine.declareIntercept(state, playerId, String(action.interceptorInstanceId));
        break;
      case 'ACTIVATE_ABILITY':
        result = GameEngine.activateAbility(
          state,
          playerId,
          String(action.cardInstanceId),
          (action.targetIds as string[]) ?? [],
          (action.handCostIds as string[]) ?? [],
          (action.reservableIds as string[]) ?? [],
          typeof action.abilityIndex === 'number' ? action.abilityIndex : undefined,
          typeof action.lineageCardInstanceId === 'string' ? action.lineageCardInstanceId : undefined
        );
        break;
      case 'RESOLVE_DECK_VIEW':
        result = GameEngine.resolveDeckView(
          state,
          playerId,
          (action.topIds as string[]) ?? [],
          (action.bottomIds as string[]) ?? []
        );
        break;
      case 'RESOLVE_CHOICE':
        result = GameEngine.resolveChoice(state, playerId, String(action.optionId));
        break;
      case 'RESOLVE_NAME_CARD':
        result = GameEngine.resolveNameCard(state, playerId, String(action.cardName ?? ''));
        break;
      case 'DISMISS_REVEAL':
        state.revealedCards = null;
        result = { ok: true };
        break;
      case 'PASS':
        result = GameEngine.passPriority(state, playerId);
        break;
      case 'MANUAL':
        result = GameEngine.manualAction(state, playerId, action.payload as any);
        break;
    }

    if (state.winnerId) {
      room.status = 'FINISHED';
      this.broadcastLobby();
    }

    if (result.ok) {
      if (!room.history) room.history = [];
      room.history.push({ actorId: playerId, turnNumber: beforeSnapshot.turnNumber, state: beforeSnapshot });
      if (room.history.length > 40) room.history.shift();
      this.runAutoPassLoop(room);
      this.broadcastRoom(room);
      this.scheduleBotTurn(room);
    }
    return result;
  }

  private runAutoPassLoop(room: Room): void {
    const state = room.gameState;
    if (!state || !state.autoPassPlayerId) return;

    let guard = 0;
    while (state.autoPassPlayerId && !state.winnerId && guard < 20) {
      guard++;
      const autoId = state.autoPassPlayerId;
      const p = state.players[autoId];
      if (!p || state.turnNumber !== state.autoPassTurnNumber) {
        state.autoPassPlayerId = null;
        state.autoPassTurnNumber = null;
        break;
      }
      if (state.stack.length > 0 || state.phase === 'COMBAT_DEFEND' || p.pendingChoice || p.pendingDeckView || p.pendingNameCard) {
        state.autoPassPlayerId = null;
        state.autoPassTurnNumber = null;
        GameEngine.addLog(
          state,
          `Auto-Pass interrupted for ${p.name} (new card/attack/choice).`,
          `偵測到新牌／攻擊／選擇，已為 ${p.name} 中斷自動讓過！`,
          autoId
        );
        break;
      }
      if (state.priorityPlayerId === autoId) {
        const res = GameEngine.passPriority(state, autoId);
        if (!res.ok) break;
        if (state.turnNumber !== state.autoPassTurnNumber) {
          state.autoPassPlayerId = null;
          state.autoPassTurnNumber = null;
          break;
        }
      } else {
        break;
      }
    }
  }

  private scheduleBotTurn(room: Room, depth = 0): void {
    const state = room.gameState;
    if (!state || state.winnerId || depth > 25) return;
    const botSeat = room.seats.find((s) => s.isBot);
    if (!botSeat) return;
    // CRITICAL: Pause Bot completely while ANY human player has an open pendingChoice / pendingDeckView / pendingNameCard (e.g. Seiryuu's Command double On Attack choices!)
    const humanHasPending = state.playerOrder.some((pid) => {
      if (pid === botSeat.playerId) return false;
      const hp = state.players[pid];
      return Boolean(hp?.pendingChoice || hp?.pendingDeckView || hp?.pendingNameCard);
    });
    if (humanHasPending) return;
    const botState = state.players[botSeat.playerId];
    const hasPendingPrompt = Boolean(
      botState?.pendingChoice || botState?.pendingDeckView || botState?.pendingNameCard
    );
    if (state.priorityPlayerId !== botSeat.playerId && !hasPendingPrompt) return;

    setTimeout(() => {
      if (!room.gameState || room.gameState.winnerId) return;
      const stillHumanPending = room.gameState.playerOrder.some((pid) => {
        if (pid === botSeat.playerId) return false;
        const hp = room.gameState!.players[pid];
        return Boolean(hp?.pendingChoice || hp?.pendingDeckView || hp?.pendingNameCard);
      });
      if (stillHumanPending) return;
      const bs = room.gameState.players[botSeat.playerId];
      const stillPending = Boolean(bs?.pendingChoice || bs?.pendingDeckView || bs?.pendingNameCard);
      if (room.gameState.priorityPlayerId !== botSeat.playerId && !stillPending) return;

      const acted = BotPlayer.step(room.gameState, botSeat.playerId);
      if (room.gameState.winnerId) {
        room.status = 'FINISHED';
        this.broadcastLobby();
      }
      if (acted) {
        this.runAutoPassLoop(room);
        this.broadcastRoom(room);
        const bsAfter = room.gameState.players[botSeat.playerId];
        const morePending = Boolean(bsAfter?.pendingChoice || bsAfter?.pendingDeckView || bsAfter?.pendingNameCard);
        if ((room.gameState.priorityPlayerId === botSeat.playerId || morePending) && !room.gameState.winnerId) {
          this.scheduleBotTurn(room, depth + 1);
        }
      }
    }, 450);
  }
}

export const roomManager = new RoomManager();
