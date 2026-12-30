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
  gameState: GameState | null;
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
      gameState: null,
      sockets: new Map(),
    };
    this.rooms.set(id, room);
    this.broadcastLobby();
    return room;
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
    room.gameState = GameEngine.createInitialState(
      room.id,
      room.seats.map((s) => ({ id: s.playerId, name: s.name, deck: s.deck })),
      (slug) => cardCatalog.getBySlug(slug)
    );
    this.broadcastRoom(room);
    this.broadcastLobby();
    this.scheduleBotTurn(room);
  }

  handleGameAction(roomId: string, playerId: string, action: Record<string, unknown>): { ok: boolean; error?: string } {
    const room = this.getRoom(roomId);
    if (!room || !room.gameState) return { ok: false, error: 'Game not active.' };

    const state = room.gameState;
    let result: { ok: boolean; error?: string } = { ok: false, error: 'Unknown action.' };

    switch (action.type) {
      case 'PLAY_CARD':
        result = GameEngine.playCard(
          state,
          playerId,
          String(action.cardInstanceId),
          (action.handCostIds as string[]) ?? [],
          (action.floatingGraveyardIds as string[]) ?? [],
          (action.targetIds as string[]) ?? []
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
          String(action.targetInstanceId)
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
          (action.handCostIds as string[]) ?? []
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
      this.broadcastRoom(room);
      this.scheduleBotTurn(room);
    }
    return result;
  }

  private scheduleBotTurn(room: Room, depth = 0): void {
    const state = room.gameState;
    if (!state || state.winnerId || depth > 25) return;
    const botSeat = room.seats.find((s) => s.isBot);
    if (!botSeat || state.priorityPlayerId !== botSeat.playerId) return;

    setTimeout(() => {
      if (!room.gameState || room.gameState.winnerId) return;
      if (room.gameState.priorityPlayerId !== botSeat.playerId) return;

      const acted = BotPlayer.step(room.gameState, botSeat.playerId);
      if (room.gameState.winnerId) {
        room.status = 'FINISHED';
        this.broadcastLobby();
      }
      if (acted) {
        this.broadcastRoom(room);
        if (room.gameState.priorityPlayerId === botSeat.playerId && !room.gameState.winnerId) {
          this.scheduleBotTurn(room, depth + 1);
        }
      }
    }, 450);
  }
}

export const roomManager = new RoomManager();
