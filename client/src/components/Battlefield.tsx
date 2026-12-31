import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowRight,
  Bot,
  Check,
  Copy,
  Eye,
  Layers,
  LogOut,
  Shield,
  Swords,
  Wrench,
  X,
} from 'lucide-react';
import type {
  CardData,
  CardInstance,
  DeckList,
  GameState,
  RoomDetail,
} from '../types';
import { CardInspector } from './CardInspector';
import { CardModal } from './CardModal';
import { HoverCardPreview } from './HoverCardPreview';

interface BattlefieldProps {
  roomId: string;
  playerId: string;
  starterDecks: DeckList[];
  top8Decks?: DeckList[];
  savedDecks: DeckList[];
  isMobile?: boolean;
  onLeaveRoom: () => void;
}

const PHASE_LABELS: Record<string, string> = {
  WAKE_UP: '甦醒階段 (Wake Up)',
  MATERIALIZE: '物質化階段 (Materialize)',
  RECOLLECTION: '回憶階段 (Recollection)',
  DRAW: '抽牌階段 (Draw)',
  MAIN: '主要階段 (Main)',
  COMBAT_DEFEND: '防禦宣告 (Combat Defend)',
  END: '結束階段 (End)',
};

const COUNTER_META: Record<
  string,
  { labelZh: string; icon: string; badgeCls: string; descZh: string }
> = {
  quest: {
    labelZh: '任務指示物 (Quest)',
    icon: '📜',
    badgeCls: 'bg-amber-500 text-slate-950 border-amber-300',
    descZh:
      '郭嘉（Guo Jia）與 Fatestone 系列專用指示物。可用於觸發或支付相關效果（例如 Fabled Azurite Fatestone 可移除勇者身上 10 個 Quest 指示物來甦醒並轉化）。',
  },
  enlighten: {
    labelZh: '啟迪指示物 (Enlighten)',
    icon: '💡',
    badgeCls: 'bg-sky-500 text-slate-950 border-sky-300',
    descZh: '每有 1 個 Enlighten 指示物，通常可強化法術或用於觸發／支付法師與牧師職業卡牌的額外效果。',
  },
  preparation: {
    labelZh: '準備指示物 (Preparation)',
    icon: '🎯',
    badgeCls: 'bg-rose-500 text-white border-rose-300',
    descZh: '用於支付具有「Prepare N」關鍵字或陷阱卡的額外費用，可從勇者身上移除以獲得強化或免除費用。',
  },
  buff: {
    labelZh: '增益指示物 (Buff)',
    icon: '💪',
    badgeCls: 'bg-emerald-500 text-slate-950 border-emerald-300',
    descZh: '每個 Buff 指示物使該單位獲得 +1 攻擊力（POWER）與 +1 生命值（LIFE）。',
  },
  empower: {
    labelZh: '強化指示物 (Empower)',
    icon: '⚡',
    badgeCls: 'bg-purple-500 text-white border-purple-300',
    descZh: '這回合你下一張使用的法術（Spell）牌，使用與結算時視為勇者等級額外 +N。',
  },
  bulwark: {
    labelZh: '壁壘指示物 (Bulwark)',
    icon: '🛡️',
    badgeCls: 'bg-indigo-500 text-white border-indigo-300',
    descZh: '用於抵擋傷害或維持防禦效果的指示物。',
  },
  charge: {
    labelZh: '充能指示物 (Charge)',
    icon: '🔋',
    badgeCls: 'bg-yellow-400 text-slate-950 border-yellow-200',
    descZh: '累積充能數量以觸發「On Charge N」能力或作為啟動異能的消耗資源。',
  },
};

function getCounterInfo(key: string) {
  return (
    COUNTER_META[key.toLowerCase()] ?? {
      labelZh: `${key} 指示物`,
      icon: '◆',
      badgeCls: 'bg-[#2f9c8f] text-white border-[#4fd1c2]',
      descZh: `目前此物件上放置了「${key}」指示物，供相關卡牌效果讀取或消耗。`,
    }
  );
}

function instanceToCardData(inst: CardInstance): CardData {
  return {
    uuid: inst.instanceId,
    slug: inst.slug,
    name: inst.name,
    types: inst.types,
    subtypes: inst.subtypes,
    classes: inst.classes,
    elements: inst.elements,
    costMemory: inst.costMemory,
    costReserve: inst.costReserve,
    power: inst.power,
    life: inst.life,
    level: inst.level,
    durability: inst.durability,
    speed: inst.speed,
    effect: inst.effect,
    effectRaw: inst.effect,
    flavor: null,
    imageUrl: inst.imageUrl,
    setPrefix: '',
    rarity: 0,
    scripted: inst.scripted,
    translation: {
      nameZh: inst.nameZh,
      effectZh: inst.effectZh,
      source: 'tcgtw',
      updatedAt: '',
    },
  };
}

export const Battlefield: React.FC<BattlefieldProps> = ({
  roomId,
  playerId,
  starterDecks,
  top8Decks = [],
  savedDecks,
  isMobile = false,
  onLeaveRoom,
}) => {
  const wsRef = useRef<WebSocket | null>(null);
  const [room, setRoom] = useState<RoomDetail | null>(null);
  const [gameState, setGameState] = useState<GameState | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [inspectedCard, setInspectedCard] = useState<CardData | null>(null);
  const [copied, setCopied] = useState(false);

  // Modals / Interactive states
  const [showMaterialModal, setShowMaterialModal] = useState(false);
  const [viewingZone, setViewingZone] = useState<{ title: string; cards: CardInstance[] } | null>(null);
  const [modalCard, setModalCard] = useState<CardData | null>(null);
  const [hoveredCard, setHoveredCard] = useState<CardInstance | null>(null);
  const [hoveredCounter, setHoveredCounter] = useState<{
    key: string;
    count: number;
    ownerName: string;
  } | null>(null);
  const [showFullLog, setShowFullLog] = useState(false);
  const [showMobileInspector, setShowMobileInspector] = useState(false);
  const [showStackModal, setShowStackModal] = useState(false);
  const [peekingBoard, setPeekingBoard] = useState(false);
  const [deckViewOrder, setDeckViewOrder] = useState<string[]>([]);
  const [deckViewBottomIds, setDeckViewBottomIds] = useState<string[]>([]);
  const [turnBanner, setTurnBanner] = useState<{
    turn: number;
    playerName: string;
    isMine: boolean;
    diceText?: string;
  } | null>(null);
  const lastTurnRef = useRef<number>(0);
  const lastPendingMatRef = useRef<number>(0);

  const [pendingPlay, setPendingPlay] = useState<{
    mode: 'PLAY_CARD' | 'MATERIALIZE' | 'ACTIVATE_ABILITY';
    card: CardInstance;
    requiredCost: number;
  } | null>(null);
  const [selectedHandCostIds, setSelectedHandCostIds] = useState<string[]>([]);
  const [selectedReservableIds, setSelectedReservableIds] = useState<string[]>([]);
  const [selectedFloatingIds, setSelectedFloatingIds] = useState<string[]>([]);
  const [selectedTargetId, setSelectedTargetId] = useState<string>('');
  const [attackingSourceId, setAttackingSourceId] = useState<string | null>(null);

  useEffect(() => {
    if (!gameState) return;
    if (gameState.turnNumber !== lastTurnRef.current) {
      lastTurnRef.current = gameState.turnNumber;
      const activeName = gameState.players[gameState.activePlayerId]?.name ?? '';
      let diceText: string | undefined;
      if (gameState.turnNumber === 1 && gameState.diceRoll) {
        diceText = Object.entries(gameState.diceRoll.rolls)
          .map(([pid, val]) => `${gameState.players[pid]?.name ?? pid}: ${val}點`)
          .join(' vs ');
      }
      setTurnBanner({
        turn: gameState.turnNumber,
        playerName: activeName,
        isMine: gameState.activePlayerId === playerId,
        diceText,
      });
      const timer = setTimeout(() => setTurnBanner(null), 2600);
      return () => clearTimeout(timer);
    }
  }, [gameState?.turnNumber, gameState?.activePlayerId, playerId]);

  useEffect(() => {
    const pm = gameState?.players[playerId]?.pendingMaterialize ?? 0;
    if (pm > lastPendingMatRef.current) {
      setShowMaterialModal(true);
    }
    lastPendingMatRef.current = pm;
  }, [gameState?.players[playerId]?.pendingMaterialize, playerId]);

  const pendingDeckViewId = gameState?.players[playerId]?.pendingDeckView?.id;
  const pendingChoiceId = gameState?.players[playerId]?.pendingChoice?.id;
  const [selectedCardIds, setSelectedCardIds] = useState<string[]>([]);
  useEffect(() => {
    setPeekingBoard(false);
    setSelectedCardIds([]);
    const pdv = gameState?.players[playerId]?.pendingDeckView;
    if (pdv) {
      setDeckViewOrder(pdv.cards.map((c) => c.instanceId));
      setDeckViewBottomIds([]);
    } else {
      setDeckViewOrder([]);
      setDeckViewBottomIds([]);
    }
  }, [pendingDeckViewId, playerId]);

  useEffect(() => {
    if (pendingChoiceId) {
      setPeekingBoard(false);
    }
  }, [pendingChoiceId]);

  useEffect(() => {
    let closed = false;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;

    const connect = () => {
      if (closed) return;
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const wsHost = window.location.port === '5173' ? 'localhost:3001' : window.location.host;
      const wsUrl = `${protocol}//${wsHost}/ws?roomId=${encodeURIComponent(
        roomId
      )}&playerId=${encodeURIComponent(playerId)}`;
      const ws = new WebSocket(wsUrl);
      wsRef.current = ws;

      ws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(ev.data) as {
            type: string;
            room?: RoomDetail;
            gameState?: GameState | null;
            error?: string;
          };
          if (msg.type === 'ROOM_STATE') {
            if (msg.room) setRoom(msg.room);
            if (msg.gameState !== undefined) setGameState(msg.gameState);
          } else if (msg.type === 'ERROR' && msg.error) {
            setErrorMsg(msg.error);
            setTimeout(() => setErrorMsg(null), 4000);
          }
        } catch {
          // ignore
        }
      };

      ws.onclose = () => {
        if (!closed) {
          retryTimer = setTimeout(connect, 1500);
        }
      };
    };

    connect();

    return () => {
      closed = true;
      if (retryTimer) clearTimeout(retryTimer);
      wsRef.current?.close();
    };
  }, [roomId, playerId]);

  const sendAction = (action: Record<string, unknown>) => {
    wsRef.current?.send(JSON.stringify({ type: 'GAME_ACTION', action }));
  };

  const handleCopyRoomId = () => {
    navigator.clipboard.writeText(roomId);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const handleAddBot = async () => {
    await fetch(`/api/rooms/${encodeURIComponent(roomId)}/bot`, { method: 'POST' });
  };

  // Waiting Room View
  if (!gameState) {
    const allDecks = [...starterDecks, ...savedDecks];
    const mySeat = room?.seats.find((s) => s.playerId === playerId);

    return (
      <div className="mx-auto max-w-3xl space-y-6 p-6">
        <div className="flex items-center justify-between rounded-2xl border border-slate-800 bg-slate-900/80 p-5">
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-xl font-bold text-amber-300">{room?.name ?? '載入房間中...'}</h2>
              <button
                onClick={handleCopyRoomId}
                className="inline-flex items-center gap-1 rounded bg-slate-800 px-2.5 py-1 font-mono text-xs text-slate-200 hover:bg-slate-700"
              >
                #{roomId}
                {copied ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
              </button>
            </div>
            <p className="mt-1 text-xs text-slate-400">
              將房號分享給好友即可加入；雙方選擇牌組並按下「準備就緒」即開始對戰。
            </p>
          </div>
          <button
            onClick={onLeaveRoom}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-300 hover:bg-slate-800"
          >
            <LogOut className="h-3.5 w-3.5" />
            離開房間
          </button>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          {[0, 1].map((idx) => {
            const seat = room?.seats[idx];
            if (!seat) {
              return (
                <div
                  key={idx}
                  className="flex flex-col items-center justify-center gap-3 rounded-xl border border-dashed border-slate-700 bg-slate-900/40 p-6 text-center"
                >
                  <p className="text-sm text-slate-400">等待玩家加入...</p>
                  <button
                    onClick={handleAddBot}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-sky-500/40 bg-sky-500/15 px-3 py-1.5 text-xs font-medium text-sky-300 hover:bg-sky-500/25"
                  >
                    <Bot className="h-3.5 w-3.5" />
                    加入電腦對手 (AI Bot 練習)
                  </button>
                </div>
              );
            }

            const isMe = seat.playerId === playerId;
            return (
              <div
                key={seat.playerId}
                className={`rounded-xl border p-4 ${
                  seat.ready
                    ? 'border-emerald-500/50 bg-emerald-950/20'
                    : 'border-slate-800 bg-slate-900/70'
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="font-bold text-slate-100">
                    {seat.name} {isMe && '(你)'}
                  </span>
                  <span
                    className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                      seat.ready
                        ? 'bg-emerald-500/20 text-emerald-300'
                        : 'bg-slate-800 text-slate-400'
                    }`}
                  >
                    {seat.ready ? '已準備' : '準備中'}
                  </span>
                </div>
                <p className="mt-2 text-xs text-slate-400">使用牌組：{seat.deckName}</p>

                {seat.isBot && (
                  <div className="mt-4">
                    <label className="mb-1 block text-[11px] text-slate-400">
                      切換電腦對手使用牌組（預設冠軍，可選前 8 名）：
                    </label>
                    <select
                      onChange={(e) => {
                        const deck = [...top8Decks, ...allDecks].find((d) => d.id === e.target.value);
                        if (deck) {
                          wsRef.current?.send(JSON.stringify({ type: 'SET_BOT_DECK', deck }));
                        }
                      }}
                      className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-200"
                    >
                      {top8Decks.length > 0 && (
                        <optgroup label="最新賽事 Top 8（冠軍～8強）">
                          {top8Decks.map((d) => (
                            <option key={d.id} value={d.id}>
                              {d.name}
                            </option>
                          ))}
                        </optgroup>
                      )}
                      <optgroup label="預組與自訂牌組">
                        {allDecks.map((d) => (
                          <option key={d.id} value={d.id}>
                            {d.name}
                          </option>
                        ))}
                      </optgroup>
                    </select>
                  </div>
                )}

                {isMe && (
                  <div className="mt-4 space-y-2.5">
                    <select
                      onChange={(e) => {
                        const deck = allDecks.find((d) => d.id === e.target.value);
                        if (deck) {
                          wsRef.current?.send(JSON.stringify({ type: 'SET_DECK', deck }));
                        }
                      }}
                      className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-200"
                    >
                      {allDecks.map((d) => (
                        <option key={d.id} value={d.id}>
                          {d.name}
                        </option>
                      ))}
                    </select>
                    <button
                      onClick={() => wsRef.current?.send(JSON.stringify({ type: 'TOGGLE_READY' }))}
                      className={`w-full rounded-lg py-2 text-xs font-bold transition ${
                        mySeat?.ready
                          ? 'bg-slate-700 text-slate-200 hover:bg-slate-600'
                          : 'bg-amber-500 text-slate-950 hover:bg-amber-400'
                      }`}
                    >
                      {mySeat?.ready ? '取消準備' : '準備就緒'}
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    );
  }

  // Active Game Battlefield View
  const isSpectator = !gameState.players[playerId];
  const me = gameState.players[playerId] ?? gameState.players[gameState.playerOrder[0]];
  const oppId = gameState.playerOrder.find((id) => id !== (me?.id ?? playerId));
  const opp = oppId ? gameState.players[oppId] : null;
  const isMyPriority = !isSpectator && gameState.priorityPlayerId === playerId;
  const isMyTurn = gameState.activePlayerId === (me?.id ?? playerId);

  const getCardTargetReq = (card: CardInstance, mode: 'PLAY_CARD' | 'ACTIVATE_ABILITY' = 'PLAY_CARD') => {
    let text = (card.effect ?? '').replace(/\*\*/g, '').replace(/\*(.*?)\*/g, '$1');
    if (mode === 'PLAY_CARD') {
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
    } else {
      const abLine = text.split(/\n+/).find((line) => {
        const l = line.trim();
        const colonIdx = l.indexOf(':');
        if (colonIdx <= 0 || /^(?:\[[^\]]+\]\s*)*On Enter/i.test(l)) return false;
        const costPart = l.slice(0, colonIdx);
        return /\[REST\]|\bRest\b|\bBanish\b|\(\d+\)|\(X\)/i.test(costPart);
      });
      text = abLine ?? text;
    }
    if (!/\btarget\b/i.test(text) || /\bnegate target\b/i.test(text)) {
      return { needsTarget: false, required: false, labelZh: '', candidates: [] as Array<{ u: CardInstance; side: string }> };
    }
    const optional = /up to one target|you may/i.test(text);
    const another = /\banother target\b/i.test(text);
    const subMatch = text.match(/target\s+(?!opposing\b|attacking\b)(\w+)\s+ally\b/i);
    const reqSubtype = subMatch ? subMatch[1].toUpperCase() : undefined;
    const allyItemWeapon = /target\s+ally,\s*item,\s*or\s*weapon/i.test(text);
    const allyOnly = !allyItemWeapon && /\btarget\s+(?:\w+\s+)?ally\b/i.test(text) && !/champion or ally/i.test(text);
    const champOnly = /\btarget\s+champion\b/i.test(text) && !/champion or ally/i.test(text);
    const nonChamp = allyItemWeapon || /\btarget\s+non-champion\b/i.test(text);
    const unitOnly = !allyOnly && !champOnly && !nonChamp && /\btarget\s+unit\b|champion or ally/i.test(text);
    const ctrl = /\btarget\b(?:\s+\w+){0,4}\s+(?:unit|ally|allies|champion|object|item|weapon|phantasia|domain)s?\s+you don't control\b|\bopposing\b/i.test(text)
      ? 'OPPONENT'
      : /\btarget\b(?:\s+\w+){0,4}\s+(?:unit|ally|allies|champion|object|item|weapon|phantasia|domain)s?\s+you control\b/i.test(text)
        ? 'SELF'
        : 'ANY';

    const pool = [
      ...(opp && ctrl !== 'SELF' ? opp.field.map((u) => ({ u, side: '對手' })) : []),
      ...(me && ctrl !== 'OPPONENT' ? me.field.map((u) => ({ u, side: '我方' })) : []),
    ].filter(({ u }) => {
      if (another && u.instanceId === card.instanceId) return false;
      if (allyOnly && !u.types.includes('ALLY')) return false;
      if (champOnly && !u.types.includes('CHAMPION')) return false;
      if (nonChamp && u.types.includes('CHAMPION')) return false;
      if (unitOnly && !u.types.includes('ALLY') && !u.types.includes('CHAMPION')) return false;
      if (reqSubtype && !u.subtypes.includes(reqSubtype)) return false;
      return true;
    });

    const labelZh = reqSubtype
      ? `${reqSubtype} 盟友`
      : allyOnly
        ? '盟友'
        : champOnly
          ? '勇者'
          : nonChamp
            ? '非勇者物件'
            : '場上單位';
    return { needsTarget: true, required: !optional, labelZh, candidates: pool };
  };

  const getEffectiveCostClient = (card: CardInstance, mode: 'PLAY_CARD' | 'MATERIALIZE'): number => {
    let cost = mode === 'MATERIALIZE' ? (card.costMemory ?? 0) : (card.costReserve ?? 0);
    if (!me) return cost;
    const text = (card.effect ?? '').replace(/\*\*/g, '').replace(/\*(.*?)\*/g, '$1');
    const champ = me.field.find((c) => c.instanceId === me.championInstanceId);
    const isSpell = card.subtypes?.includes('SPELL') ?? false;
    const effectiveLv = (champ?.level ?? 0) + (isSpell ? (champ?.counters?.['empower'] ?? 0) : 0);
    const targetVerb = mode === 'MATERIALIZE' ? 'materialize' : 'activate';

    for (const rawLine of text.split(/\n+/)) {
      let clean = rawLine.trim();
      if (!clean) continue;
      let ok = true;
      while (/^\[([^\]]+)\]/.test(clean)) {
        const m = clean.match(/^\[([^\]]+)\]\s*/)!;
        const tag = m[1].trim();
        clean = clean.slice(m[0].length);
        if (/^Class Bonus$/i.test(tag)) {
          if (!champ || !card.classes.some((cls) => champ.classes.includes(cls))) { ok = false; break; }
        } else if (/^Level (\d+)\+$/i.test(tag)) {
          const lv = parseInt(tag.match(/^Level (\d+)\+$/i)![1], 10);
          if ((champ?.level ?? 0) < lv) { ok = false; break; }
        } else if (/^Memory (\d+)\+$/i.test(tag)) {
          const mem = parseInt(tag.match(/^Memory (\d+)\+$/i)![1], 10);
          if (me.memory.length < mem) { ok = false; break; }
        } else if (/^(.+) Bonus$/i.test(tag)) {
          const who = tag.match(/^(.+) Bonus$/i)![1].trim();
          if (!champ || !new RegExp(who.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i').test(champ.name)) {
            ok = false; break;
          }
        }
      }
      if (!ok) continue;

      if (/\bEfficiency\b/i.test(clean)) cost -= effectiveLv;

      const perZoneMatch = clean.match(
        new RegExp(`this card costs (\\d+) less to ${targetVerb} for each (\\w+) element card in your (banishment|graveyard)`, 'i')
      );
      if (perZoneMatch) {
        const per = parseInt(perZoneMatch[1], 10);
        const el = perZoneMatch[2].toUpperCase();
        const zone = perZoneMatch[3].toLowerCase() as 'banishment' | 'graveyard';
        const cnt = me[zone].filter((c) => c.elements.some((e) => e.toUpperCase() === el)).length;
        cost -= per * cnt;
        continue;
      }

      const perAllyMatch = clean.match(
        new RegExp(`this card costs (\\d+) less to ${targetVerb} for each (\\w+) ally you control`, 'i')
      );
      if (perAllyMatch) {
        const per = parseInt(perAllyMatch[1], 10);
        const sub = perAllyMatch[2].toUpperCase();
        const cnt = me.field.filter((u) => u.types.includes('ALLY') && u.subtypes.includes(sub)).length;
        cost -= per * cnt;
        continue;
      }

      const condCtrlMatch = clean.match(
        new RegExp(`As long as you control (?:a|an) (\\w+) (ally|object|item|weapon),? this card costs (\\d+) less to ${targetVerb}`, 'i')
      );
      if (condCtrlMatch) {
        const sub = condCtrlMatch[1].toUpperCase();
        const kind = condCtrlMatch[2].toUpperCase();
        const hasIt = me.field.some(
          (u) => (kind === 'OBJECT' || u.types.includes(kind)) && (u.subtypes.includes(sub) || u.elements.includes(sub))
        );
        if (hasIt) cost -= parseInt(condCtrlMatch[3], 10);
        continue;
      }

      const twoOrMoreMatch = clean.match(
        new RegExp(`As long as you control two or more Fatestone[^,]*,? this card costs (\\d+) less to ${targetVerb}`, 'i')
      );
      if (twoOrMoreMatch) {
        const cnt = me.field.filter((u) => u.subtypes.includes('FATESTONE') || u.subtypes.includes('FATEBOUND')).length;
        if (cnt >= 2) cost -= parseInt(twoOrMoreMatch[1], 10);
        continue;
      }

      const simpleMatch = clean.match(new RegExp(`this card costs (\\d+) less to ${targetVerb}\\b`, 'i'));
      if (simpleMatch && !/for each|if it targets|as long as/i.test(clean)) {
        cost -= parseInt(simpleMatch[1], 10);
      }
    }

    if (mode === 'MATERIALIZE' && card.types.includes('CHAMPION')) {
      for (const f of me.field) {
        const m = (f.effect ?? '').replace(/\*\*/g, '').match(/Champion cards you materialize cost (\d+) less/i);
        if (m) cost -= parseInt(m[1], 10);
      }
    }
    return Math.max(0, cost);
  };

  const startPlayCard = (card: CardInstance) => {
    const cost = getEffectiveCostClient(card, 'PLAY_CARD');
    setSelectedHandCostIds([]);
    setSelectedReservableIds([]);
    setSelectedFloatingIds([]);
    setSelectedTargetId('');
    setPeekingBoard(false);
    setPendingPlay({ mode: 'PLAY_CARD', card, requiredCost: cost });
  };

  const getEffectiveMemoryCost = (card: CardInstance): number => getEffectiveCostClient(card, 'MATERIALIZE');

  const startMaterialize = (card: CardInstance) => {
    const cost = getEffectiveMemoryCost(card);
    setSelectedHandCostIds([]);
    setSelectedReservableIds([]);
    setSelectedFloatingIds([]);
    setSelectedTargetId('');
    setPeekingBoard(false);
    setShowMaterialModal(false);
    setPendingPlay({ mode: 'MATERIALIZE', card, requiredCost: cost });
  };

  const getActivationCost = (unit: CardInstance): number | null => {
    const text = (unit.effect ?? '').replace(/\*\*/g, '').replace(/\*(.*?)\*/g, '$1');
    const escaped = unit.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const norm = text.replace(new RegExp(escaped, 'g'), 'CARDNAME');
    if (
      unit.types.includes('CHAMPION') &&
      (unit.slug === 'diao-chan-enchantress' ||
        unit.lineage?.includes('Diao Chan, Enchantress') ||
        /Inherited Effect\s*[—-]\s*\[REST\]:\s*Activate a Reaction Spell card from your memory/i.test(norm))
    ) {
      return isMyTurn ? null : 0;
    }
    for (const rawLine of norm.split(/\n+/)) {
      const line = rawLine.trim();
      if (!line || /^(?:On Enter|On Attack|On Death|On Hit|On Leave)\b/i.test(line)) continue;
      const colonIdx = line.indexOf(':');
      if (colonIdx <= 0) continue;
      const costPart = line.slice(0, colonIdx);
      const effectPart = line.slice(colonIdx + 1).trim();
      const hasRest = /\[REST\]|\bRest CARDNAME\b/i.test(costPart);
      const hasBanish = /\bBanish CARDNAME\b/i.test(costPart);
      const numMatch = costPart.match(/\((\d+)\)/);
      if (!hasRest && !hasBanish && !numMatch) continue;
      let cost = numMatch ? parseInt(numMatch[1], 10) : 0;
      const firstTime = effectPart.match(
        /This ability costs \((\d+)\) less to activate the first time you activate it/i
      );
      if (firstTime && (unit.abilityActivationCount ?? 0) === 0) {
        cost = Math.max(0, cost - parseInt(firstTime[1], 10));
      }
      const perMat = effectPart.match(
        /This ability costs \((\d+)\) less to activate for each card you['’]ve materialized this turn/i
      );
      if (perMat) {
        cost = Math.max(0, cost - parseInt(perMat[1], 10) * (me?.materializeCountThisTurn ?? 0));
      }
      // Hide/disable if requires removing X counters from champion and champion doesn't have enough
      const remMatch = effectPart.match(
        /remove (a|an|one|two|three|four|five|six|seven|eight|nine|ten|\d+) (\w+) counters? from your champion/i
      );
      if (remMatch && me) {
        const wordMap: Record<string, number> = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
        const req = wordMap[remMatch[1].toLowerCase()] ?? parseInt(remMatch[1], 10);
        const champ = me.field.find((c) => c.instanceId === me.championInstanceId);
        const have = champ?.counters[remMatch[2].toLowerCase()] ?? 0;
        if (have < req) return null;
      }
      return cost;
    }
    return null;
  };

  const confirmPendingPlay = () => {
    if (!pendingPlay) return;
    if (pendingPlay.mode === 'PLAY_CARD') {
      sendAction({
        type: 'PLAY_CARD',
        cardInstanceId: pendingPlay.card.instanceId,
        handCostIds: selectedHandCostIds,
        reservableIds: selectedReservableIds,
        floatingGraveyardIds: selectedFloatingIds,
        targetIds: selectedTargetId ? [selectedTargetId] : [],
      });
    } else if (pendingPlay.mode === 'ACTIVATE_ABILITY') {
      sendAction({
        type: 'ACTIVATE_ABILITY',
        cardInstanceId: pendingPlay.card.instanceId,
        handCostIds: selectedHandCostIds,
        reservableIds: selectedReservableIds,
        targetIds: selectedTargetId ? [selectedTargetId] : [],
      });
    } else {
      sendAction({
        type: 'MATERIALIZE',
        cardInstanceId: pendingPlay.card.instanceId,
        handCostIds: selectedHandCostIds,
        floatingGraveyardIds: selectedFloatingIds,
      });
    }
    setPendingPlay(null);
    setHoveredCard(null);
  };

  const renderFieldUnit = (unit: CardInstance, isOpponent: boolean) => {
    const totalPower = (unit.power ?? 0) + unit.powerMod;
    const totalLife = (unit.life ?? 0) + unit.lifeMod;
    const isAttackableUnit =
      unit.types.includes('CHAMPION') ||
      unit.types.includes('ALLY') ||
      (unit.types.includes('DOMAIN') && unit.life !== null);
    const isTargetableForAttack = Boolean(attackingSourceId && isOpponent && isAttackableUnit);
    const isChampion = unit.types.includes('CHAMPION');

    return (
      <div
        key={unit.instanceId}
        onMouseEnter={() => setHoveredCard(unit)}
        onMouseLeave={() => setHoveredCard(null)}
        onClick={() => {
          setInspectedCard(instanceToCardData(unit));
          if (isTargetableForAttack && attackingSourceId) {
            sendAction({
              type: 'ATTACK',
              attackerInstanceId: attackingSourceId,
              targetInstanceId: unit.instanceId,
            });
            setAttackingSourceId(null);
          }
        }}
        className={`relative flex ${isMobile ? 'w-24' : 'w-28'} shrink-0 cursor-pointer flex-col overflow-hidden rounded-lg border transition ${
          unit.rested ? 'rotate-2 opacity-80 border-slate-600' : 'border-slate-700'
        } ${
          isTargetableForAttack
            ? 'ring-2 ring-rose-500 border-rose-400'
            : attackingSourceId === unit.instanceId
              ? 'ring-2 ring-amber-400'
              : 'hover:border-amber-400/70'
        } bg-slate-950`}
      >
        <div className="relative h-24 w-full bg-slate-900">
          {unit.imageUrl && (
            <img src={unit.imageUrl} alt={unit.name} className="h-full w-full object-cover" />
          )}
          {isChampion && (
            <span className="absolute left-1 top-1 rounded bg-amber-500/90 px-1 text-[9px] font-bold text-slate-950">
              Lv.{unit.level ?? 0}
            </span>
          )}
          {unit.rested && (
            <span className="absolute right-1 top-1 rounded bg-slate-900/90 px-1 text-[9px] text-slate-300">
              橫置
            </span>
          )}
          {unit.ephemeral && (
            <span className="absolute bottom-1 left-1 rounded bg-purple-700/90 px-1 text-[9px] text-white">
              Ephemeral
            </span>
          )}
          {(() => {
            const kwText = (unit.effect ?? '').replace(/\*\*/g, '').replace(/\*(.*?)\*/g, '$1').replace(/\([^)]*\)/g, ' ');
            const isStealth = /\bStealth\b/i.test(kwText);
            const isTaunt = /\bTaunt\b/i.test(kwText);
            const isIntercept = /\bIntercept\b/i.test(kwText);
            const isShroud = /\b(?:Spellshroud|Omnishroud)\b/i.test(kwText);
            const isTrueSight = /\bTrue Sight\b/i.test(kwText);
            if (!isStealth && !isTaunt && !isIntercept && !isShroud && !isTrueSight) return null;
            return (
              <div className="absolute bottom-1 right-1 flex flex-wrap justify-end gap-0.5">
                {isStealth && (
                  <span className="rounded bg-indigo-600/95 px-1 py-0.5 text-[9px] font-bold text-white shadow ring-1 ring-indigo-300/60">
                    🕶️ 潛行
                  </span>
                )}
                {isTaunt && (
                  <span className="rounded bg-amber-600/95 px-1 py-0.5 text-[9px] font-bold text-white shadow">
                    🛡️ 嘲諷
                  </span>
                )}
                {isIntercept && (
                  <span className="rounded bg-sky-600/95 px-1 py-0.5 text-[9px] font-bold text-white shadow">
                    ⚔️ 攔截
                  </span>
                )}
                {isShroud && (
                  <span className="rounded bg-teal-600/95 px-1 py-0.5 text-[9px] font-bold text-white shadow">
                    ✨ 護罩
                  </span>
                )}
                {isTrueSight && (
                  <span className="rounded bg-emerald-600/95 px-1 py-0.5 text-[9px] font-bold text-white shadow">
                    👁️ 真視
                  </span>
                )}
              </div>
            );
          })()}
        </div>
        {unit.lockedCardName && (
          <div className="border-t border-rose-500/40 bg-rose-950/80 px-1 py-0.5 text-[9px] font-bold text-rose-200 truncate">
            🔒 封鎖：{unit.lockedCardName}
          </div>
        )}
        {/* Prominent Counter Badges */}
        {Object.entries(unit.counters ?? {}).some(([, cnt]) => cnt > 0) && (
          <div className="flex flex-wrap gap-1 border-t border-slate-800 bg-slate-900/95 px-1 py-1">
            {Object.entries(unit.counters ?? {})
              .filter(([, cnt]) => cnt > 0)
              .map(([key, cnt]) => {
                const info = getCounterInfo(key);
                return (
                  <span
                    key={key}
                    onMouseEnter={(e) => {
                      e.stopPropagation();
                      setHoveredCounter({ key, count: cnt, ownerName: unit.nameZh || unit.name });
                    }}
                    onMouseLeave={() => setHoveredCounter(null)}
                    className={`inline-flex items-center gap-0.5 rounded-full border px-1.5 py-0.5 text-[10px] font-extrabold shadow-sm ${info.badgeCls}`}
                  >
                    <span>{info.icon}</span>
                    <span className="uppercase">{key}</span>
                    <span>×{cnt}</span>
                  </span>
                );
              })}
          </div>
        )}
        <div className="p-1 text-[10px]">
          <div className="truncate font-semibold text-slate-100">{unit.nameZh || unit.name}</div>
          {(unit.power !== null || unit.life !== null) && (
            <div className="mt-0.5 flex items-center justify-between font-mono">
              <span className="text-rose-300">⚔ {totalPower}</span>
              <span className="text-emerald-300">
                ♥ {Math.max(0, totalLife - unit.damage)}/{totalLife}
              </span>
            </div>
          )}
        </div>
        {!isOpponent && (
          <div className="relative z-10 flex border-t border-slate-800 bg-slate-900/90 text-[9px]">
            {(isChampion || unit.types.includes('ALLY')) && !unit.rested && isMyTurn && gameState.phase === 'MAIN' && (
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  setAttackingSourceId((prev) =>
                    prev === unit.instanceId ? null : unit.instanceId
                  );
                }}
                className="flex-1 py-0.5 text-rose-300 hover:bg-rose-500/20"
              >
                攻擊
              </button>
            )}
            {gameState.phase === 'COMBAT_DEFEND' &&
              isMyPriority &&
              !unit.rested &&
              unit.types.includes('ALLY') &&
              /\bIntercept\b/i.test(
                (unit.effect ?? '').replace(/\*\*/g, '').replace(/\*(.*?)\*/g, '$1').replace(/\([^)]*\)/g, ' ')
              ) && (
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    sendAction({ type: 'INTERCEPT', interceptorInstanceId: unit.instanceId });
                  }}
                  className="flex-1 py-0.5 text-sky-300 hover:bg-sky-500/20"
                >
                  攔截
                </button>
              )}
            {isMyPriority &&
              (() => {
                const actCost = getActivationCost(unit);
                if (actCost === null) return null;
                return (
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      const needsAbTarget = getCardTargetReq(unit, 'ACTIVATE_ABILITY').needsTarget;
                      if (actCost === 0 && !needsAbTarget) {
                        setHoveredCard(null);
                        sendAction({ type: 'ACTIVATE_ABILITY', cardInstanceId: unit.instanceId });
                      } else {
                        setHoveredCard(null);
                        setSelectedHandCostIds([]);
                        setSelectedReservableIds([]);
                        setSelectedFloatingIds([]);
                        setSelectedTargetId('');
                        setPeekingBoard(false);
                        setPendingPlay({ mode: 'ACTIVATE_ABILITY', card: unit, requiredCost: actCost });
                      }
                    }}
                    className="flex-1 py-0.5 text-amber-300 hover:bg-amber-500/20"
                  >
                    發動{actCost > 0 ? `(${actCost})` : '(0)'}
                  </button>
                );
              })()}
            <button
              onClick={(e) => {
                e.stopPropagation();
                sendAction({
                  type: 'MANUAL',
                  payload: { type: 'TOGGLE_REST', instanceId: unit.instanceId },
                });
              }}
              className="flex-1 py-0.5 text-slate-400 hover:bg-slate-800"
            >
              橫/醒
            </button>
          </div>
        )}
      </div>
    );
  };

  return (
    <div
      className={
        isMobile
          ? 'flex flex-col gap-2 p-1.5 pb-20'
          : 'grid min-h-[calc(100vh-64px)] grid-cols-1 gap-2 p-2 lg:h-[calc(100vh-64px)] lg:grid-cols-12'
      }
    >
      {/* Main Board (9 cols on desktop, full width stack on mobile) */}
      <div
        className={`flex flex-col justify-between gap-2 rounded-xl border border-slate-800 bg-slate-900/50 ${
          isMobile ? 'p-2' : 'overflow-y-auto p-2.5 lg:col-span-9'
        }`}
      >
        {errorMsg && (
          <div className="rounded-lg border border-rose-500/50 bg-rose-500/20 px-3 py-1.5 text-xs text-rose-200">
            {errorMsg}
          </div>
        )}

        {isSpectator && (
          <div className="flex items-center justify-between rounded-xl border border-sky-500/40 bg-sky-500/15 px-3 py-2 text-xs text-sky-200">
            <span className="flex items-center gap-1.5 font-bold">
              <Eye className="h-4 w-4 text-sky-300" />
              觀戰模式（僅供觀看對戰，隱藏雙方手牌與記憶區）
            </span>
            <button
              onClick={onLeaveRoom}
              className="rounded-lg bg-slate-800 px-3 py-1 text-[11px] font-semibold text-slate-200 hover:bg-slate-700"
            >
              離開觀戰
            </button>
          </div>
        )}

        {gameState.winnerId && (
          <div className="rounded-xl border border-amber-400 bg-amber-500/20 p-3 text-center text-sm font-bold text-amber-300">
            對戰結束！勝利者：{gameState.players[gameState.winnerId]?.name}
          </div>
        )}

        {/* Opponent Area */}
        {opp && (
          <div
            className={`flex flex-col gap-2 rounded-xl border p-2.5 transition ${
              !isMyTurn
                ? 'border-rose-500/60 bg-rose-950/15 ring-1 ring-rose-500/30'
                : 'border-slate-800/80 bg-slate-950/60'
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400">
              <span className="flex items-center gap-2 font-bold text-slate-200">
                {opp.name}
                {!isMyTurn && (
                  <span className="rounded bg-rose-500/20 px-2 py-0.5 text-[10px] text-rose-300">
                    對手回合中
                  </span>
                )}
              </span>
              <div className="flex flex-wrap items-center gap-2">
                {!isSpectator && (
                  <button
                    onClick={() => {
                      if (window.confirm('確定要重新開始整局遊戲嗎？（目前的對戰進度將會全部重置）')) {
                        sendAction({ type: 'RESTART_GAME' });
                      }
                    }}
                    title="重新開始整局遊戲"
                    className="mr-3 rounded border border-rose-500/40 bg-rose-950/50 px-2 py-0.5 text-[11px] font-semibold text-rose-300 hover:bg-rose-900/60"
                  >
                    🔄 重開整局
                  </button>
                )}
                <span>手牌: {opp.hand.length}</span>
                <button
                  onClick={() =>
                    setViewingZone({
                      title: `${opp.name} 的記憶區（面朝下蓋牌）`,
                      cards: opp.memory,
                    })
                  }
                  className="rounded bg-slate-900 px-2 py-0.5 text-slate-300 hover:bg-slate-800 hover:text-white"
                >
                  記憶區 (蓋牌): {opp.memory.length}
                </button>
                <span>主牌庫: {opp.mainDeck.length}</span>
                <span>物質牌庫: {opp.materialDeck.length}</span>
                <button
                  onClick={() =>
                    setViewingZone({ title: `${opp.name} 的墓地`, cards: opp.graveyard })
                  }
                  className="rounded bg-slate-900 px-2 py-0.5 text-slate-300 hover:bg-slate-800 hover:text-white"
                >
                  墓地: {opp.graveyard.length}
                </button>
                <button
                  onClick={() =>
                    setViewingZone({ title: `${opp.name} 的放逐區`, cards: opp.banishment })
                  }
                  className="rounded bg-slate-900 px-2 py-0.5 text-slate-300 hover:bg-slate-800 hover:text-white"
                >
                  放逐區: {opp.banishment.length}
                </button>
              </div>
            </div>
            <div className="flex gap-2 overflow-x-auto pb-1">
              {opp.field.map((u) => renderFieldUnit(u, true))}
            </div>
          </div>
        )}

        {/* Center: Prominent Turn / Phase Bar + Stack + Priority */}
        <div
          className={`flex flex-wrap items-center justify-between gap-3 rounded-2xl border-2 px-4 py-3.5 shadow-lg transition ${
            isMyTurn
              ? 'border-[#4fd1c2]/60 bg-gradient-to-r from-[#11253a] via-[#0f1c36] to-[#11253a]'
              : 'border-rose-500/50 bg-gradient-to-r from-[#241226] via-[#15122b] to-[#241226]'
          }`}
        >
          <div className="flex flex-wrap items-center gap-3">
            <span
              className={`rounded-xl px-3 py-1.5 text-sm font-extrabold tracking-wide shadow ${
                isMyTurn
                  ? 'bg-[#2f9c8f] text-white'
                  : 'bg-rose-600/90 text-white'
              }`}
            >
              第 {gameState.turnNumber} 回合 · {isMyTurn ? '🟢 你的回合' : '🔴 對手回合'}
            </span>
            <span className="rounded-lg border border-amber-400/40 bg-amber-500/15 px-3 py-1 text-sm font-bold text-amber-300">
              {PHASE_LABELS[gameState.phase] ?? gameState.phase}
            </span>
            {attackingSourceId && (
              <span className="animate-pulse rounded-lg bg-rose-500/25 px-2.5 py-1 text-xs font-bold text-rose-200">
                請點選對手的英雄或隨從作為攻擊目標
              </span>
            )}
          </div>

          <div className="flex items-center gap-2">
            {gameState.stack.length > 0 && (
              <div className="flex items-center gap-1.5 rounded-lg border border-purple-500/50 bg-purple-950/40 px-2.5 py-1 text-xs text-purple-200">
                <button
                  onClick={() => setShowStackModal(true)}
                  className="inline-flex items-center gap-1 font-bold text-purple-200 hover:text-white"
                  title="點擊檢視完整堆疊內容"
                >
                  <Layers className="h-3.5 w-3.5 text-purple-300" />
                  檢視堆疊 ({gameState.stack.length})
                </button>
                <div className="flex items-center gap-1">
                  {[...gameState.stack].reverse().map((item, idx) => (
                    <div
                      key={item.id}
                      onMouseEnter={() => item.cardSnapshot && setHoveredCard(item.cardSnapshot)}
                      onMouseLeave={() => setHoveredCard(null)}
                      onClick={() => {
                        if (item.cardSnapshot) {
                          const cd = instanceToCardData(item.cardSnapshot);
                          setInspectedCard(cd);
                          setModalCard(cd);
                        } else {
                          setShowStackModal(true);
                        }
                      }}
                      title={`${idx === 0 ? '[下一個結算] ' : ''}${item.nameZh || item.name}（點擊放大）`}
                      className="relative h-8 w-6 cursor-pointer overflow-hidden rounded border border-purple-400/60 bg-slate-950 hover:border-[#4fd1c2]"
                    >
                      {item.cardSnapshot?.imageUrl ? (
                        <img
                          src={item.cardSnapshot.imageUrl}
                          alt={item.name}
                          className="h-full w-full object-contain"
                        />
                      ) : (
                        <span className="flex h-full items-center justify-center text-[8px]">
                          #{idx + 1}
                        </span>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {gameState.combat && (
              <div className="flex items-center gap-1 rounded-lg border border-rose-500/40 bg-rose-950/30 px-2.5 py-1 text-xs text-rose-200">
                <Swords className="h-3.5 w-3.5" />
                戰鬥進行中
              </div>
            )}

            {!isSpectator &&
              ((isMyTurn && gameState.phase === 'MATERIALIZE' && !me.materializedThisTurn) ||
                (me.pendingMaterialize ?? 0) > 0) && (
                <button
                  onClick={() => setShowMaterialModal(true)}
                  className="animate-pulse rounded-lg bg-purple-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-purple-500"
                >
                  物質化 (Materialize{(me.pendingMaterialize ?? 0) > 0 ? ` ×${me.pendingMaterialize}` : ''})
                </button>
              )}

            {!isSpectator && (
              <>
                <button
                  onClick={() => sendAction({ type: 'REQUEST_UNDO', kind: 'ACTION' })}
                  title="請求回復上一個動作（需雙方同意，對戰電腦自動同意）"
                  className="rounded-lg border border-slate-700 bg-slate-800/80 px-2.5 py-1.5 text-[11px] font-semibold text-slate-200 hover:bg-slate-700"
                >
                  ↩️ 回復上一步
                </button>
                <button
                  onClick={() => sendAction({ type: 'REQUEST_UNDO', kind: 'TURN' })}
                  title="請求回復到本回合開始（需雙方同意，對戰電腦自動同意）"
                  className="rounded-lg border border-slate-700 bg-slate-800/80 px-2.5 py-1.5 text-[11px] font-semibold text-slate-200 hover:bg-slate-700"
                >
                  ⏮️ 回復回合
                </button>

                <button
                  disabled={!isMyPriority}
                  onClick={() => sendAction({ type: 'PASS' })}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-4 py-1.5 text-xs font-bold transition ${
                    !isMyPriority
                      ? 'bg-slate-800 text-slate-500 cursor-not-allowed'
                      : gameState.stack.length > 0
                        ? 'animate-pulse bg-emerald-500 text-slate-950 hover:bg-emerald-400'
                        : 'bg-amber-500 text-slate-950 hover:bg-amber-400'
                  }`}
                >
                  {!isMyPriority
                    ? '等待對手響應...'
                    : gameState.stack.length > 0
                      ? '⚡ 結算堆疊效果 (Resolve)'
                      : '讓過 / 進入下一階段'}
                  <ArrowRight className="h-3.5 w-3.5" />
                </button>

                {gameState.autoPassPlayerId === playerId ? (
                  <button
                    onClick={() => sendAction({ type: 'CANCEL_AUTO_PASS' })}
                    className="rounded-lg border border-amber-400 bg-amber-500/20 px-3 py-1.5 text-[11px] font-bold text-amber-200 hover:bg-amber-500/30"
                  >
                    ⏹️ 取消自動讓過
                  </button>
                ) : (
                  <button
                    onClick={() => sendAction({ type: 'AUTO_PASS_TURN' })}
                    title="自動讓過直到下一回合開始（若對手使用新牌或發動攻擊會自動中斷）"
                    className="rounded-lg border border-sky-500/40 bg-sky-500/15 px-3 py-1.5 text-[11px] font-semibold text-sky-300 hover:bg-sky-500/25"
                  >
                    ⏭️ 跳過到下回合
                  </button>
                )}
              </>
            )}
          </div>
        </div>

        {/* Player Field + Memory + Zones */}
        {me && (
          <div
            className={`flex flex-col gap-2 rounded-xl border p-2.5 transition ${
              isMyTurn
                ? 'border-[#4fd1c2]/60 bg-[#2f9c8f]/10 ring-1 ring-[#4fd1c2]/30'
                : 'border-slate-800 bg-slate-950/60'
            }`}
          >
            <div className="flex gap-2 overflow-x-auto pb-1">
              {me.field.map((u) => renderFieldUnit(u, isSpectator))}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-800/80 pt-2 text-xs text-slate-400">
              <div className="flex flex-wrap gap-2">
                <button
                  onClick={() =>
                    setViewingZone({ title: '我的記憶區 (Memory)', cards: me.memory })
                  }
                  className="rounded bg-slate-900 px-2 py-0.5 text-sky-300 hover:bg-slate-800"
                >
                  記憶區 (Memory): {me.memory.length}
                </button>
                <span className="rounded bg-slate-900 px-2 py-0.5">
                  主牌庫: {me.mainDeck.length}
                </span>
                <button
                  onClick={() => setShowMaterialModal(true)}
                  className="rounded bg-purple-950/50 px-2 py-0.5 text-purple-300 hover:bg-purple-900/50"
                >
                  物質牌庫: {me.materialDeck.length}
                </button>
                <button
                  onClick={() =>
                    setViewingZone({ title: '我的墓地 (Graveyard)', cards: me.graveyard })
                  }
                  className="rounded bg-slate-900 px-2 py-0.5 text-slate-300 hover:bg-slate-800"
                >
                  墓地: {me.graveyard.length}
                </button>
                <button
                  onClick={() =>
                    setViewingZone({ title: '我的放逐區 (Banishment)', cards: me.banishment })
                  }
                  className="rounded bg-slate-900 px-2 py-0.5 text-slate-300 hover:bg-slate-800"
                >
                  放逐區: {me.banishment.length}
                </button>
              </div>

              {/* Manual Sandbox Controls */}
              <div className="flex items-center gap-1.5">
                <Wrench className="h-3 w-3 text-slate-500" />
                <button
                  onClick={() =>
                    sendAction({ type: 'MANUAL', payload: { type: 'DRAW', count: 1 } })
                  }
                  className="rounded border border-slate-700 px-2 py-0.5 text-[11px] text-slate-300 hover:bg-slate-800"
                >
                  手動抽1
                </button>
                {me.championInstanceId && (
                  <>
                    <button
                      onClick={() =>
                        sendAction({
                          type: 'MANUAL',
                          payload: {
                            type: 'ADJUST_DAMAGE',
                            instanceId: me.championInstanceId!,
                            delta: -1,
                          },
                        })
                      }
                      className="rounded border border-slate-700 px-2 py-0.5 text-[11px] text-emerald-300 hover:bg-slate-800"
                    >
                      英雄+1血
                    </button>
                    <button
                      onClick={() =>
                        sendAction({
                          type: 'MANUAL',
                          payload: {
                            type: 'ADJUST_DAMAGE',
                            instanceId: me.championInstanceId!,
                            delta: 1,
                          },
                        })
                      }
                      className="rounded border border-slate-700 px-2 py-0.5 text-[11px] text-rose-300 hover:bg-slate-800"
                    >
                      英雄-1血
                    </button>
                  </>
                )}
              </div>
            </div>

            {/* Hand (hidden in spectator mode) */}
            {!isSpectator && (
              <div className="flex gap-2.5 overflow-x-auto pt-1 pb-1">
                {me.hand.map((card) => (
                  <div
                    key={card.instanceId}
                    onMouseEnter={() => setHoveredCard(card)}
                    onMouseLeave={() => setHoveredCard(null)}
                    onClick={() => setInspectedCard(instanceToCardData(card))}
                    className="group relative flex w-28 shrink-0 cursor-pointer flex-col overflow-hidden rounded-lg border border-slate-700 bg-slate-950 transition hover:-translate-y-1 hover:border-[#4fd1c2]"
                  >
                    <div className="relative aspect-[63/88] w-full overflow-hidden bg-slate-950">
                      {card.imageUrl && (
                        <img
                          src={card.imageUrl}
                          alt={card.name}
                          className="h-full w-full object-contain"
                        />
                      )}
                      <span className="absolute left-1 top-1 rounded bg-sky-600/90 px-1.5 py-0.5 text-[10px] font-bold text-white shadow">
                        R:{getEffectiveCostClient(card, 'PLAY_CARD')}
                      </span>
                    </div>
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        startPlayCard(card);
                      }}
                      className="w-full bg-[#2f9c8f] py-1 text-[11px] font-bold text-white hover:bg-[#38b2a3]"
                    >
                      打出
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Right Sidebar: Desktop Inspector + Log, or Mobile Bottom Action Bar + Drawer */}
      {isMobile ? (
        <>
          <div className="fixed inset-x-0 bottom-0 z-30 flex items-center justify-around gap-2 border-t border-slate-800 bg-[#111b38]/95 px-3 py-2 backdrop-blur-md">
            <button
              onClick={() => setShowMobileInspector(true)}
              className="flex-1 rounded-lg border border-[#4fd1c2]/40 bg-[#2f9c8f]/20 py-2 text-xs font-bold text-[#4fd1c2]"
            >
              🔍 卡牌詳情{inspectedCard ? ` (${inspectedCard.translation?.nameZh || inspectedCard.name})` : ''}
            </button>
            <button
              onClick={() => setShowFullLog(true)}
              className="rounded-lg border border-slate-700 bg-slate-800/90 px-3 py-2 text-xs font-bold text-slate-200"
            >
              📜 紀錄 ({gameState.logs.length})
            </button>
            <button
              onClick={onLeaveRoom}
              className="rounded-lg border border-rose-500/40 bg-rose-500/15 px-3 py-2 text-xs font-bold text-rose-300"
            >
              離開
            </button>
          </div>

          {showMobileInspector && (
            <div
              onClick={() => setShowMobileInspector(false)}
              className="fixed inset-0 z-40 flex items-end bg-black/75"
            >
              <div
                onClick={(e) => e.stopPropagation()}
                className="flex max-h-[85vh] w-full flex-col overflow-hidden rounded-t-2xl border-t border-[#4fd1c2]/50 bg-[#111b38] p-3"
              >
                <div className="mb-2 flex items-center justify-between border-b border-slate-800 pb-2">
                  <span className="text-sm font-bold text-[#4fd1c2]">卡牌詳情</span>
                  <button
                    onClick={() => setShowMobileInspector(false)}
                    className="rounded-lg bg-slate-800 px-3 py-1 text-xs text-slate-200"
                  >
                    關閉
                  </button>
                </div>
                <div className="min-h-0 flex-1 overflow-y-auto">
                  <CardInspector card={inspectedCard} />
                </div>
              </div>
            </div>
          )}
        </>
      ) : (
        <div className="flex flex-col gap-2 overflow-hidden lg:col-span-3">
          <div className="min-h-0 flex-1 overflow-hidden">
            <CardInspector card={inspectedCard} />
          </div>
          <div className="flex h-28 shrink-0 flex-col overflow-hidden rounded-xl border border-slate-800 bg-slate-900/80 p-2.5">
            <div className="mb-1 flex items-center justify-between text-xs font-bold text-slate-300">
              <span className="flex items-center gap-1.5">
                <Shield className="h-3.5 w-3.5 text-[#4fd1c2]" />
                對戰紀錄 ({gameState.logs.length})
              </span>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => setShowFullLog(true)}
                  className="rounded bg-slate-800 px-2 py-0.5 text-[10px] text-[#4fd1c2] hover:bg-slate-700"
                >
                  放大紀錄
                </button>
                <button onClick={onLeaveRoom} className="text-[11px] text-rose-400 hover:underline">
                  離開
                </button>
              </div>
            </div>
            <div className="flex-1 space-y-1 overflow-y-auto pr-1 text-[11px]">
              {gameState.logs.slice(0, 6).map((log) => (
                <div key={log.id} className="truncate rounded bg-slate-950/70 px-2 py-0.5 text-slate-300">
                  {log.textZh}
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Turn Change & Dice Roll Banner */}
      {turnBanner && (
        <div className="pointer-events-none fixed inset-x-0 top-20 z-40 flex justify-center px-4">
          <div
            className={`rounded-2xl border px-6 py-3 text-center shadow-2xl backdrop-blur-md transition ${
              turnBanner.isMine
                ? 'border-[#4fd1c2] bg-[#111b38]/95 text-[#4fd1c2]'
                : 'border-rose-500/70 bg-[#1a1025]/95 text-rose-300'
            }`}
          >
            <div className="text-lg font-extrabold tracking-wide">
              第 {turnBanner.turn} 回合 — 輪到 {turnBanner.playerName}{' '}
              {turnBanner.isMine ? '（你的回合）' : '（對手回合）'}
            </div>
            {turnBanner.diceText && (
              <div className="mt-1 text-xs text-amber-300">
                🎲 擲骰決定先攻：{turnBanner.diceText}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Zone Viewer Modal (Memory / Graveyard / Banishment) */}
      {viewingZone && (
        <div
          onClick={() => setViewingZone(null)}
          className="fixed inset-0 z-40 flex items-center justify-center bg-black/75 p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="flex max-h-[85vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-[#2f9c8f]/40 bg-[#111b38] shadow-2xl"
          >
            <div className="flex items-center justify-between border-b border-slate-800 px-5 py-3">
              <h3 className="text-base font-bold text-[#4fd1c2]">
                {viewingZone.title}（{viewingZone.cards.length} 張）— 點擊卡牌可放大檢視中文翻譯
              </h3>
              <button
                onClick={() => setViewingZone(null)}
                className="rounded-lg bg-slate-800 p-1.5 text-slate-300 hover:bg-slate-700"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-4">
              {viewingZone.cards.length === 0 ? (
                <div className="py-12 text-center text-sm text-slate-400">此區域目前沒有卡牌</div>
              ) : (
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 md:grid-cols-5">
                  {viewingZone.cards.map((c) => (
                    <div
                      key={c.instanceId}
                      onMouseEnter={() => setHoveredCard(c)}
                      onMouseLeave={() => setHoveredCard(null)}
                      onClick={() => {
                        const cd = instanceToCardData(c);
                        setInspectedCard(cd);
                        setModalCard(cd);
                      }}
                      className="group flex cursor-pointer flex-col overflow-hidden rounded-xl border border-slate-700 bg-slate-950 hover:border-[#4fd1c2]"
                    >
                      <div className="aspect-[63/88] w-full overflow-hidden bg-slate-950">
                        {c.slug === 'face-down' ? (
                          <div className="flex h-full flex-col items-center justify-center border-2 border-dashed border-slate-700 bg-gradient-to-br from-[#162244] to-[#0b1226] p-2 text-center">
                            <span className="text-lg font-extrabold text-[#4fd1c2]/60">GA</span>
                            <span className="mt-1 text-[10px] text-slate-400">蓋牌（不可檢視）</span>
                          </div>
                        ) : c.imageUrl ? (
                          <img
                            src={c.imageUrl}
                            alt={c.name}
                            className="h-full w-full object-contain transition group-hover:scale-105"
                          />
                        ) : (
                          <div className="flex h-full items-center justify-center p-2 text-center text-xs text-slate-400">
                            {c.name}
                          </div>
                        )}
                      </div>
                      <div className="p-2 text-xs">
                        <div className="truncate font-bold text-slate-100">{c.nameZh || c.name}</div>
                        <div className="mt-0.5 line-clamp-2 text-[10px] text-slate-400">
                          {c.effectZh}
                        </div>
                        {c.playableFromBanishment && c.ownerId === playerId && (
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              setViewingZone(null);
                              startPlayCard(c);
                            }}
                            className="mt-2 w-full rounded bg-amber-600 py-1 text-[11px] font-bold text-white hover:bg-amber-500"
                          >
                            ⚡ 從放逐區使用 (費用 R:{getEffectiveCostClient(c, 'PLAY_CARD')})
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Materialize Selection Modal */}
      {showMaterialModal && me && (
        <div
          onClick={() => setShowMaterialModal(false)}
          className="fixed inset-0 z-40 flex items-center justify-center bg-black/75 p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="max-h-[85vh] w-full max-w-4xl overflow-y-auto rounded-2xl border border-purple-500/40 bg-[#111b38] p-5"
          >
            <div className="mb-3 flex items-center justify-between">
              <h3 className="text-base font-bold text-purple-300">
                物質牌組 (Material Deck) — 點擊卡圖可放大檢視中文翻譯
              </h3>
              <button
                onClick={() => setShowMaterialModal(false)}
                className="rounded-lg bg-slate-800 px-3 py-1 text-xs text-slate-300 hover:bg-slate-700"
              >
                關閉
              </button>
            </div>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 md:grid-cols-5">
              {me.materialDeck.map((card) => (
                <div
                  key={card.instanceId}
                  onMouseEnter={() => setHoveredCard(card)}
                  onMouseLeave={() => setHoveredCard(null)}
                  className="flex flex-col overflow-hidden rounded-xl border border-slate-700 bg-slate-950"
                >
                  <div
                    onClick={() => {
                      const cd = instanceToCardData(card);
                      setInspectedCard(cd);
                      setModalCard(cd);
                    }}
                    className="aspect-[63/88] w-full cursor-pointer overflow-hidden bg-slate-950"
                  >
                    {card.imageUrl && (
                      <img
                        src={card.imageUrl}
                        alt={card.name}
                        className="h-full w-full object-contain hover:scale-105 transition"
                      />
                    )}
                  </div>
                  <div className="p-2 text-xs">
                    <div className="truncate font-bold text-slate-100">{card.nameZh || card.name}</div>
                    <div className="text-[10px] text-purple-300">
                      Memory 費用: {getEffectiveMemoryCost(card)}{' '}
                      {getEffectiveMemoryCost(card) !== (card.costMemory ?? 0) && (
                        <span className="text-emerald-400">(原 {card.costMemory ?? 0})</span>
                      )}{' '}
                      {card.level !== null ? `· Lv.${card.level}` : ''}
                    </div>
                    {((isMyTurn && gameState.phase === 'MATERIALIZE' && !me.materializedThisTurn) ||
                      (me.pendingMaterialize ?? 0) > 0 ||
                      (isMyTurn &&
                        gameState.phase === 'MAIN' &&
                        gameState.stack.length === 0 &&
                        /activate this card from your material deck/i.test(card.effect ?? ''))) && (
                      <button
                        onClick={() => startMaterialize(card)}
                        className="mt-2 w-full rounded bg-purple-600 py-1 text-[11px] font-bold text-white hover:bg-purple-500"
                      >
                        {/activate this card from your material deck/i.test(card.effect ?? '') &&
                        gameState.phase === 'MAIN'
                          ? '從物質牌組使用'
                          : '物質化'}
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Cost Payment & Target Modal (Visual Image + Text + Peek Board Toggle) */}
      {pendingPlay && me && peekingBoard && (
        <div className="fixed bottom-4 left-1/2 z-50 flex -translate-x-1/2 items-center gap-4 rounded-2xl border border-[#4fd1c2] bg-[#111b38]/95 px-5 py-3 shadow-2xl">
          <span className="text-xs font-bold text-[#4fd1c2]">
            正在檢視戰場 — 操作中：{pendingPlay.card.nameZh || pendingPlay.card.name}
          </span>
          <button
            onClick={() => setPeekingBoard(false)}
            className="rounded-lg bg-[#2f9c8f] px-4 py-1.5 text-xs font-bold text-white hover:bg-[#38b2a3]"
          >
            返回選擇
          </button>
        </div>
      )}

      {pendingPlay && me && !peekingBoard && (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/80 p-4">
          <div className="flex max-h-[90vh] w-full max-w-3xl flex-col gap-4 overflow-y-auto rounded-2xl border border-[#2f9c8f]/50 bg-[#111b38] p-5 shadow-2xl">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-3">
              <div>
                <h3 className="text-base font-bold text-[#4fd1c2]">
                  {pendingPlay.mode === 'MATERIALIZE'
                    ? '物質化費用支付'
                    : pendingPlay.mode === 'ACTIVATE_ABILITY'
                      ? '發動異能費用支付'
                      : '打出卡牌費用支付'}
                  ：{pendingPlay.card.nameZh || pendingPlay.card.name}
                </h3>
                <p className="mt-0.5 text-xs text-slate-300">
                  需要支付 <span className="font-bold text-amber-300">{pendingPlay.requiredCost}</span> 點費用
                  {pendingPlay.mode === 'PLAY_CARD' &&
                    (pendingPlay.card.costReserve ?? 0) > pendingPlay.requiredCost && (
                      <span className="ml-1.5 text-emerald-400">
                        （原 {pendingPlay.card.costReserve}，已減免 {(pendingPlay.card.costReserve ?? 0) - pendingPlay.requiredCost}）
                      </span>
                    )}
                </p>
              </div>
              <button
                onClick={() => setPeekingBoard(true)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-sky-500/40 bg-sky-500/15 px-3 py-1.5 text-xs font-semibold text-sky-300 hover:bg-sky-500/25"
              >
                <Eye className="h-3.5 w-3.5" />
                一鍵檢視戰場
              </button>
            </div>

            {/* Step 1: Visual Target Selection (clearly separated from cost payment) */}
            {pendingPlay.mode !== 'MATERIALIZE' &&
              (() => {
                const req = getCardTargetReq(
                  pendingPlay.card,
                  pendingPlay.mode === 'ACTIVATE_ABILITY' ? 'ACTIVATE_ABILITY' : 'PLAY_CARD'
                );
                if (!req.needsTarget) return null;
                return (
                  <div className="space-y-2 rounded-xl border border-rose-500/40 bg-rose-950/15 p-3">
                    <div className="flex items-center gap-2 text-xs font-bold text-rose-300">
                      <span>
                        ① 選擇效果目標（{req.labelZh}）：
                      </span>
                      {req.required && (
                        <span className="rounded bg-rose-500/25 px-1.5 py-0.5 text-[10px] font-bold text-rose-200">
                          必選
                        </span>
                      )}
                    </div>
                    {req.candidates.length === 0 ? (
                      <div className="rounded-lg border border-dashed border-slate-700 bg-slate-950/60 p-3 text-xs text-slate-400">
                        場上目前沒有符合「{req.labelZh}」條件的目標。
                      </div>
                    ) : (
                      <div className="grid max-h-52 grid-cols-3 gap-2.5 overflow-y-auto pr-1 sm:grid-cols-5">
                        {req.candidates.map(({ u, side }) => {
                          const picked = selectedTargetId === u.instanceId;
                          const pwr = (u.power ?? 0) + u.powerMod;
                          const life = (u.life ?? 0) + u.lifeMod;
                          return (
                            <div
                              key={u.instanceId}
                              onMouseEnter={() => setHoveredCard(u)}
                              onMouseLeave={() => setHoveredCard(null)}
                              onClick={() =>
                                setSelectedTargetId((prev) =>
                                  prev === u.instanceId ? '' : u.instanceId
                                )
                              }
                              className={`cursor-pointer overflow-hidden rounded-lg border p-1.5 transition ${
                                picked
                                  ? 'border-rose-400 bg-rose-500/25 ring-2 ring-rose-400/60'
                                  : 'border-slate-700 bg-slate-950 hover:border-slate-500'
                              }`}
                            >
                              <div className="relative aspect-[63/88] w-full overflow-hidden rounded bg-slate-950">
                                {u.imageUrl && (
                                  <img
                                    src={u.imageUrl}
                                    alt={u.name}
                                    className="h-full w-full object-contain"
                                  />
                                )}
                                <span
                                  className={`absolute left-1 top-1 rounded px-1 py-0.5 text-[9px] font-bold ${
                                    side === '對手'
                                      ? 'bg-rose-600/90 text-white'
                                      : 'bg-[#2f9c8f]/90 text-white'
                                  }`}
                                >
                                  {side}
                                </span>
                              </div>
                              <div className="mt-1 truncate text-[11px] font-semibold text-slate-100">
                                {u.nameZh || u.name}
                              </div>
                              {(u.power !== null || u.life !== null) && (
                                <div className="text-[10px] text-slate-400">
                                  ⚔{pwr} · ♥{Math.max(0, life - u.damage)}/{life}
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })()}

            {pendingPlay.mode === 'MATERIALIZE' ? (
              <div className="space-y-3">
                <div className="rounded-lg border border-purple-500/30 bg-purple-950/20 p-3 text-xs text-purple-200">
                  <p>
                    依 Grand Archive 官方規則，物質化支付 <b>Memory 費用</b> 時，將從你的<b>記憶區（目前 {me.memory.length} 張）</b>隨機放逐{' '}
                    <b className="text-amber-300">
                      {Math.max(0, pendingPlay.requiredCost - selectedFloatingIds.length)}
                    </b>{' '}
                    張牌。
                  </p>
                  {me.memory.length + selectedFloatingIds.length < pendingPlay.requiredCost && (
                    <p className="mt-1 font-semibold text-rose-300">
                      記憶區張數不足！請先使用手牌支付 Reserve 費用累積記憶區。
                    </p>
                  )}
                </div>

                {/* Floating Memory from Graveyard */}
                {me.graveyard.some((g) => /\bFloating Memory\b/i.test(g.effect ?? '')) && (
                  <div className="space-y-2">
                    <div className="text-xs font-semibold text-amber-300">
                      可選用墓地「浮動記憶 (Floating Memory)」放逐抵扣 1 點 Memory：
                    </div>
                    <div className="grid grid-cols-3 gap-2.5 sm:grid-cols-5">
                      {me.graveyard
                        .filter((g) => /\bFloating Memory\b/i.test(g.effect ?? ''))
                        .map((c) => {
                          const picked = selectedFloatingIds.includes(c.instanceId);
                          return (
                            <div
                              key={c.instanceId}
                              onMouseEnter={() => setHoveredCard(c)}
                              onMouseLeave={() => setHoveredCard(null)}
                              onClick={() =>
                                setSelectedFloatingIds((prev) =>
                                  picked
                                    ? prev.filter((id) => id !== c.instanceId)
                                    : prev.length < pendingPlay.requiredCost
                                      ? [...prev, c.instanceId]
                                      : prev
                                )
                              }
                              className={`cursor-pointer overflow-hidden rounded-lg border p-1.5 transition ${
                                picked
                                  ? 'border-amber-400 bg-amber-500/20 ring-2 ring-amber-400/50'
                                  : 'border-slate-700 bg-slate-950 hover:border-slate-500'
                              }`}
                            >
                              <div className="aspect-[63/88] w-full overflow-hidden rounded bg-slate-950">
                                {c.imageUrl && (
                                  <img
                                    src={c.imageUrl}
                                    alt={c.name}
                                    className="h-full w-full object-contain"
                                  />
                                )}
                              </div>
                              <div className="mt-1 truncate text-[11px] font-semibold text-slate-100">
                                {c.nameZh || c.name}
                              </div>
                            </div>
                          );
                        })}
                    </div>
                  </div>
                )}
              </div>
            ) : (
              pendingPlay.requiredCost > 0 && (
                <div className="space-y-3 rounded-xl border border-sky-500/40 bg-sky-950/15 p-3">
                  <div className="text-xs font-bold text-sky-300">
                    ② 支付儲備費用（已選 {selectedHandCostIds.length + selectedReservableIds.length} / {pendingPlay.requiredCost} 點，不可超過）：
                  </div>

                  {/* Reservable Objects on Field */}
                  {me.field.some(
                    (f) =>
                      !f.rested &&
                      f.instanceId !== pendingPlay.card.instanceId &&
                      /\bReservable\b/i.test((f.effect ?? '').replace(/\*\*/g, '').replace(/\([^)]*\)/g, ' '))
                  ) && (
                    <div className="space-y-1.5">
                      <div className="text-[11px] font-semibold text-amber-300">
                        可橫置場上「Reservable」物件抵扣 1 點費用：
                      </div>
                      <div className="flex flex-wrap gap-2">
                        {me.field
                          .filter(
                            (f) =>
                              !f.rested &&
                              f.instanceId !== pendingPlay.card.instanceId &&
                              /\bReservable\b/i.test((f.effect ?? '').replace(/\*\*/g, '').replace(/\([^)]*\)/g, ' '))
                          )
                          .map((f) => {
                            const picked = selectedReservableIds.includes(f.instanceId);
                            const totalSelected = selectedHandCostIds.length + selectedReservableIds.length;
                            return (
                              <button
                                key={f.instanceId}
                                onClick={() =>
                                  setSelectedReservableIds((prev) =>
                                    picked
                                      ? prev.filter((id) => id !== f.instanceId)
                                      : totalSelected < pendingPlay.requiredCost
                                        ? [...prev, f.instanceId]
                                        : prev
                                  )
                                }
                                className={`rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition ${
                                  picked
                                    ? 'border-amber-400 bg-amber-500/25 text-amber-200 ring-1 ring-amber-400'
                                    : 'border-slate-700 bg-slate-900 text-slate-200 hover:border-amber-400/50'
                                }`}
                              >
                                {picked ? '✓ 已選橫置：' : '橫置抵 1 費：'}
                                {f.nameZh || f.name}
                              </button>
                            );
                          })}
                      </div>
                    </div>
                  )}

                  <div className="text-[11px] text-slate-300">
                    從手牌選擇放入記憶區 (Memory) 的卡牌：
                  </div>
                  <div className="grid max-h-60 grid-cols-3 gap-2.5 overflow-y-auto pr-1 sm:grid-cols-5">
                    {me.hand
                      .filter((c) => c.instanceId !== pendingPlay.card.instanceId)
                      .map((c) => {
                        const picked = selectedHandCostIds.includes(c.instanceId);
                        const totalSelected = selectedHandCostIds.length + selectedReservableIds.length;
                        return (
                          <div
                            key={c.instanceId}
                            onMouseEnter={() => setHoveredCard(c)}
                            onMouseLeave={() => setHoveredCard(null)}
                            onClick={() =>
                              setSelectedHandCostIds((prev) =>
                                picked
                                  ? prev.filter((id) => id !== c.instanceId)
                                  : totalSelected < pendingPlay.requiredCost
                                    ? [...prev, c.instanceId]
                                    : prev
                              )
                            }
                            className={`cursor-pointer overflow-hidden rounded-lg border p-1.5 transition ${
                              picked
                                ? 'border-[#4fd1c2] bg-[#2f9c8f]/25 ring-2 ring-[#4fd1c2]/60'
                                : 'border-slate-700 bg-slate-950 hover:border-slate-500'
                            }`}
                          >
                            <div className="aspect-[63/88] w-full overflow-hidden rounded bg-slate-950">
                              {c.imageUrl && (
                                <img
                                  src={c.imageUrl}
                                  alt={c.name}
                                  className="h-full w-full object-contain"
                                />
                              )}
                            </div>
                            <div className="mt-1 truncate text-[11px] font-semibold text-slate-100">
                              {c.nameZh || c.name}
                            </div>
                            <div className="text-[10px] text-sky-300">
                              R:{c.costReserve ?? 0}
                            </div>
                          </div>
                        );
                      })}
                  </div>
                </div>
              )
            )}

            <div className="flex justify-end gap-2 border-t border-slate-800 pt-3">
              <button
                onClick={() => setPendingPlay(null)}
                className="rounded-lg border border-slate-700 px-4 py-1.5 text-xs text-slate-300 hover:bg-slate-800"
              >
                取消
              </button>
              <button
                disabled={
                  (pendingPlay.mode === 'MATERIALIZE'
                    ? me.memory.length + selectedFloatingIds.length < pendingPlay.requiredCost
                    : selectedHandCostIds.length + selectedReservableIds.length !== pendingPlay.requiredCost) ||
                  (pendingPlay.mode !== 'MATERIALIZE' &&
                    (() => {
                      const req = getCardTargetReq(
                        pendingPlay.card,
                        pendingPlay.mode === 'ACTIVATE_ABILITY' ? 'ACTIVATE_ABILITY' : 'PLAY_CARD'
                      );
                      return req.needsTarget && req.required && req.candidates.length > 0 && !selectedTargetId;
                    })())
                }
                onClick={confirmPendingPlay}
                className="rounded-lg bg-[#2f9c8f] px-5 py-1.5 text-xs font-bold text-white hover:bg-[#38b2a3] disabled:opacity-40"
              >
                {pendingPlay.mode === 'MATERIALIZE'
                  ? '確認物質化'
                  : pendingPlay.mode === 'ACTIVATE_ABILITY'
                    ? '確認發動'
                    : '確認打出'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Floating Return Bar when peeking board during Choice / DeckView */}
      {(me?.pendingChoice || me?.pendingDeckView) && !pendingPlay && peekingBoard && (
        <div className="fixed bottom-4 left-1/2 z-50 flex -translate-x-1/2 items-center gap-4 rounded-2xl border border-[#4fd1c2] bg-[#111b38]/95 px-5 py-3 shadow-2xl">
          <span className="text-xs font-bold text-[#4fd1c2]">
            正在檢視戰場 — 待選擇：{me?.pendingChoice?.sourceName ?? me?.pendingDeckView?.sourceName}
          </span>
          <button
            onClick={() => setPeekingBoard(false)}
            className="rounded-lg bg-[#2f9c8f] px-4 py-1.5 text-xs font-bold text-white hover:bg-[#38b2a3]"
          >
            ↩️ 返回選擇
          </button>
        </div>
      )}

      {/* Undo Request Approval Modal (PvP) */}
      {gameState.undoRequest && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4">
          <div className="w-full max-w-md space-y-4 rounded-2xl border border-amber-400/60 bg-[#111b38] p-5 shadow-2xl">
            <h3 className="text-base font-bold text-amber-300">回復請求確認</h3>
            <p className="text-sm text-slate-100">
              {gameState.undoRequest.requesterId === playerId
                ? `已送出「回復${gameState.undoRequest.kind === 'TURN' ? '本回合' : '上一個動作'}」請求，等待對手同意中...`
                : `${gameState.undoRequest.requesterName} 請求「回復${gameState.undoRequest.kind === 'TURN' ? '本回合' : '上一個動作'}」，是否同意？`}
            </p>
            {gameState.undoRequest.requesterId !== playerId && (
              <div className="flex gap-3">
                <button
                  onClick={() => sendAction({ type: 'RESPOND_UNDO', accept: true })}
                  className="flex-1 rounded-xl bg-emerald-600 px-4 py-2 text-sm font-bold text-white hover:bg-emerald-500"
                >
                  ✓ 同意回復
                </button>
                <button
                  onClick={() => sendAction({ type: 'RESPOND_UNDO', accept: false })}
                  className="flex-1 rounded-xl bg-rose-700 px-4 py-2 text-sm font-bold text-white hover:bg-rose-600"
                >
                  ✕ 婉拒
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Interactive Choice Modal (Guo Jia Blessed Scion / Heaven's Favored, Dungeon Guide, You May, etc.) */}
      {me?.pendingChoice && !peekingBoard && (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/80 p-4">
          <div className="w-full max-w-md space-y-4 rounded-2xl border border-[#4fd1c2]/60 bg-[#111b38] p-5 shadow-2xl">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-base font-bold text-[#4fd1c2]">{me.pendingChoice.sourceName}</h3>
              <button
                onClick={() => setPeekingBoard(true)}
                className="inline-flex items-center gap-1 rounded-lg border border-sky-500/40 bg-sky-500/10 px-2.5 py-1 text-[11px] font-semibold text-sky-300 hover:bg-sky-500/20"
              >
                <Eye className="h-3.5 w-3.5" />
                查看戰場
              </button>
            </div>
            <p className="whitespace-pre-wrap text-sm text-slate-100">{me.pendingChoice.prompt}</p>
            <div className="flex flex-col gap-2">
              {me.pendingChoice.options.map((opt) => (
                <button
                  key={opt.id}
                  onClick={() => sendAction({ type: 'RESOLVE_CHOICE', optionId: opt.id })}
                  className="rounded-xl border border-[#2f9c8f]/50 bg-[#2f9c8f]/20 px-4 py-2.5 text-sm font-bold text-white transition hover:bg-[#2f9c8f]"
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Interactive Top-of-Deck Reorder / Glimpse / Select Cards Modal */}
      {me?.pendingDeckView && !peekingBoard && (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/80 p-4">
          <div className="flex max-h-[90vh] w-full max-w-4xl flex-col gap-4 overflow-y-auto rounded-2xl border border-[#4fd1c2]/50 bg-[#111b38] p-5 shadow-2xl">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-3">
              <div>
                <h3 className="text-base font-bold text-[#4fd1c2]">
                  {me.pendingDeckView.sourceName} —{' '}
                  {me.pendingDeckView.mode === 'SELECT_CARDS'
                    ? `請選擇至多 ${me.pendingDeckView.maxSelect ?? me.pendingDeckView.cards.length} 張牌（已選 ${selectedCardIds.length} 張）`
                    : `檢視牌庫頂 ${me.pendingDeckView.cards.length} 張牌`}
                </h3>
                <p className="mt-0.5 text-xs text-slate-300">
                  {me.pendingDeckView.mode === 'SELECT_CARDS'
                    ? '點擊卡片進行選擇／取消選擇（可選 0 張不放逐）'
                    : me.pendingDeckView.mode === 'CHOOSE_ONE_MEMORY'
                      ? '請選擇 1 張放入「記憶區」，另一張將自動放到牌庫底'
                      : me.pendingDeckView.mode === 'GLIMPSE'
                        ? '可調整順序並選擇放回「牌庫頂」或「牌庫底」（最左側為最頂端）'
                        : '請調整順序後放回牌庫頂（最左側為牌庫最頂端 #1）'}
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => setPeekingBoard(true)}
                  className="inline-flex items-center gap-1 rounded-lg border border-sky-500/40 bg-sky-500/10 px-3 py-1.5 text-xs font-semibold text-sky-300 hover:bg-sky-500/20"
                >
                  <Eye className="h-3.5 w-3.5" />
                  查看戰場
                </button>
                {me.pendingDeckView.mode === 'SELECT_CARDS' ? (
                  <button
                    onClick={() => {
                      sendAction({ type: 'RESOLVE_DECK_VIEW', topIds: selectedCardIds, bottomIds: [] });
                      setHoveredCard(null);
                    }}
                    className="rounded-lg bg-[#2f9c8f] px-5 py-2 text-xs font-bold text-white hover:bg-[#38b2a3]"
                  >
                    確認選擇（{selectedCardIds.length} 張）
                  </button>
                ) : (
                  me.pendingDeckView.mode !== 'CHOOSE_ONE_MEMORY' && (
                    <button
                      onClick={() => {
                        const topIds = deckViewOrder.filter((id) => !deckViewBottomIds.includes(id));
                        const bottomIds = deckViewOrder.filter((id) => deckViewBottomIds.includes(id));
                        sendAction({ type: 'RESOLVE_DECK_VIEW', topIds, bottomIds });
                        setHoveredCard(null);
                      }}
                      className="rounded-lg bg-[#2f9c8f] px-5 py-2 text-xs font-bold text-white hover:bg-[#38b2a3]"
                    >
                      確認放回牌庫{me.pendingDeckView.drawAfter > 0 ? `並抽 ${me.pendingDeckView.drawAfter} 張` : ''}
                    </button>
                  )
                )}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              {deckViewOrder.map((id, idx) => {
                const c = me.pendingDeckView!.cards.find((x) => x.instanceId === id);
                if (!c) return null;
                const isBottom = deckViewBottomIds.includes(id);
                const isSelected = selectedCardIds.includes(id);
                const isSelectMode = me.pendingDeckView!.mode === 'SELECT_CARDS';
                const maxSel = me.pendingDeckView!.maxSelect ?? me.pendingDeckView!.cards.length;
                return (
                  <div
                    key={id}
                    onMouseEnter={() => setHoveredCard(c)}
                    onMouseLeave={() => setHoveredCard(null)}
                    onClick={() => {
                      if (!isSelectMode) return;
                      setSelectedCardIds((prev) =>
                        prev.includes(id)
                          ? prev.filter((x) => x !== id)
                          : prev.length < maxSel
                            ? [...prev, id]
                            : prev
                      );
                    }}
                    className={`flex flex-col overflow-hidden rounded-xl border p-2 transition ${
                      isSelectMode ? 'cursor-pointer ' : ''
                    }${
                      isSelectMode && isSelected
                        ? 'border-[#4fd1c2] bg-[#2f9c8f]/25 ring-2 ring-[#4fd1c2]'
                        : isBottom
                          ? 'border-amber-500/60 bg-amber-950/20'
                          : 'border-slate-700 bg-slate-950'
                    }`}
                  >
                    <div className="mb-1.5 flex items-center justify-between text-[11px] font-bold">
                      <span className="text-[#4fd1c2]">
                        {isSelectMode
                          ? `${c.zone === 'memory' ? '記憶區' : '手牌'} · ${isSelected ? '✓ 已選' : '點擊選擇'}`
                          : isBottom
                            ? '牌庫底'
                            : `#${idx + 1} 牌庫頂`}
                      </span>
                      {!isSelectMode && (
                        <div className="flex gap-1">
                          <button
                            disabled={idx === 0}
                            onClick={() => {
                              if (idx === 0) return;
                              setDeckViewOrder((prev) => {
                                const copy = [...prev];
                                [copy[idx - 1], copy[idx]] = [copy[idx], copy[idx - 1]];
                                return copy;
                              });
                            }}
                            className="rounded bg-slate-800 px-1.5 py-0.5 text-slate-200 hover:bg-slate-700 disabled:opacity-30"
                          >
                            ←
                          </button>
                          <button
                            disabled={idx === deckViewOrder.length - 1}
                            onClick={() => {
                              if (idx === deckViewOrder.length - 1) return;
                              setDeckViewOrder((prev) => {
                                const copy = [...prev];
                                [copy[idx], copy[idx + 1]] = [copy[idx + 1], copy[idx]];
                                return copy;
                              });
                            }}
                            className="rounded bg-slate-800 px-1.5 py-0.5 text-slate-200 hover:bg-slate-700 disabled:opacity-30"
                          >
                            →
                          </button>
                        </div>
                      )}
                    </div>
                    <div className="aspect-[63/88] w-full overflow-hidden rounded-lg bg-slate-950">
                      {c.imageUrl && (
                        <img
                          src={c.imageUrl}
                          alt={c.name}
                          className="h-full w-full object-contain"
                        />
                      )}
                    </div>
                    <div className="mt-1.5 truncate text-xs font-bold text-slate-100">
                      {c.nameZh || c.name}
                    </div>
                    {me.pendingDeckView!.mode === 'CHOOSE_ONE_MEMORY' && (
                      <button
                        onClick={() => {
                          sendAction({ type: 'RESOLVE_DECK_VIEW', topIds: [id], bottomIds: [] });
                          setHoveredCard(null);
                        }}
                        className="mt-1.5 rounded bg-[#2f9c8f] py-1.5 text-[11px] font-bold text-white hover:bg-[#38b2a3]"
                      >
                        放入記憶區 (R:{c.costReserve ?? 0})
                      </button>
                    )}
                    {me.pendingDeckView!.mode === 'GLIMPSE' && (
                      <button
                        onClick={() =>
                          setDeckViewBottomIds((prev) =>
                            isBottom ? prev.filter((x) => x !== id) : [...prev, id]
                          )
                        }
                        className={`mt-1.5 rounded py-1 text-[11px] font-semibold ${
                          isBottom
                            ? 'bg-amber-600 text-white'
                            : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
                        }`}
                      >
                        {isBottom ? '改放牌庫頂' : '改放牌庫底'}
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* Hover Counter Tooltip */}
      {hoveredCounter && (
        <div className="pointer-events-none fixed left-4 bottom-24 z-[65] w-72 rounded-xl border border-amber-400/70 bg-[#111b38]/95 p-3 shadow-2xl backdrop-blur-md">
          {(() => {
            const info = getCounterInfo(hoveredCounter.key);
            return (
              <>
                <div className="flex items-center justify-between">
                  <span className="text-xs font-extrabold text-amber-300">
                    {info.icon} {info.labelZh}
                  </span>
                  <span className="rounded-full bg-amber-500 px-2 py-0.5 text-[11px] font-extrabold text-slate-950">
                    數量：{hoveredCounter.count}
                  </span>
                </div>
                <div className="mt-1 text-[10px] text-slate-400">
                  所在單位：{hoveredCounter.ownerName}
                </div>
                <p className="mt-1.5 text-xs leading-relaxed text-slate-200">{info.descZh}</p>
              </>
            );
          })()}
        </div>
      )}

      {/* Hover Enlarged Card Preview (desktop only, positioned over right sidebar so it never blocks field/hand buttons) */}
      {!isMobile && (
        <HoverCardPreview
          card={!modalCard && hoveredCard ? instanceToCardData(hoveredCard) : null}
          positionClassName="right-4 top-20"
        />
      )}

      {/* Effects Stack Viewer Modal */}
      {showStackModal && (
        <div
          onClick={() => setShowStackModal(false)}
          className="fixed inset-0 z-40 flex items-center justify-center bg-black/80 p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="flex max-h-[85vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-purple-500/50 bg-[#111b38] shadow-2xl"
          >
            <div className="flex items-center justify-between border-b border-slate-800 px-5 py-3">
              <div>
                <h3 className="flex items-center gap-2 text-base font-bold text-purple-300">
                  <Layers className="h-4 w-4" />
                  效果堆疊 (Effects Stack · {gameState.stack.length})
                </h3>
                <p className="text-xs text-slate-400">
                  依後進先出（LIFO）順序結算，#1 為下一個結算效果；點擊卡牌可放大檢視與切換版本
                </p>
              </div>
              <button
                onClick={() => setShowStackModal(false)}
                className="rounded-lg bg-slate-800 p-1.5 text-slate-300 hover:bg-slate-700"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-4">
              {gameState.stack.length === 0 ? (
                <div className="py-12 text-center text-sm text-slate-400">目前堆疊為空</div>
              ) : (
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                  {[...gameState.stack].reverse().map((item, idx) => (
                    <div
                      key={item.id}
                      onMouseEnter={() => item.cardSnapshot && setHoveredCard(item.cardSnapshot)}
                      onMouseLeave={() => setHoveredCard(null)}
                      onClick={() => {
                        if (item.cardSnapshot) {
                          const cd = instanceToCardData(item.cardSnapshot);
                          setInspectedCard(cd);
                          setModalCard(cd);
                        }
                      }}
                      className="group flex cursor-pointer flex-col overflow-hidden rounded-xl border border-purple-500/40 bg-slate-950 p-2 hover:border-[#4fd1c2]"
                    >
                      <div className="mb-1 flex items-center justify-between text-[11px] font-bold">
                        <span className="rounded bg-purple-600/80 px-1.5 py-0.5 text-white">
                          #{idx + 1} {idx === 0 ? '下一個結算' : ''}
                        </span>
                        <span className="text-slate-400">{item.kind}</span>
                      </div>
                      <div className="aspect-[63/88] w-full overflow-hidden rounded-lg bg-slate-950">
                        {item.cardSnapshot?.imageUrl ? (
                          <img
                            src={item.cardSnapshot.imageUrl}
                            alt={item.name}
                            className="h-full w-full object-contain transition group-hover:scale-105"
                          />
                        ) : (
                          <div className="flex h-full items-center justify-center p-2 text-center text-xs text-slate-400">
                            {item.name}
                          </div>
                        )}
                      </div>
                      <div className="mt-1.5 truncate text-xs font-bold text-slate-100">
                        {item.nameZh || item.name}
                      </div>
                      <div className="mt-0.5 line-clamp-2 text-[10px] text-slate-300">
                        {item.descriptionZh}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Full Battle Log Modal */}
      {showFullLog && (
        <div
          onClick={() => setShowFullLog(false)}
          className="fixed inset-0 z-40 flex items-center justify-center bg-black/75 p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="flex max-h-[80vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-[#2f9c8f]/40 bg-[#111b38] shadow-2xl"
          >
            <div className="flex items-center justify-between border-b border-slate-800 px-5 py-3">
              <h3 className="flex items-center gap-2 text-base font-bold text-[#4fd1c2]">
                <Shield className="h-4 w-4" />
                完整對戰紀錄 ({gameState.logs.length})
              </h3>
              <button
                onClick={() => setShowFullLog(false)}
                className="rounded-lg bg-slate-800 p-1.5 text-slate-300 hover:bg-slate-700"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="flex-1 space-y-1.5 overflow-y-auto p-4 text-xs">
              {gameState.logs.map((log) => (
                <div key={log.id} className="rounded bg-slate-950/75 px-3 py-2 text-slate-200">
                  {log.textZh}
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      <CardModal card={modalCard} onClose={() => setModalCard(null)} />
    </div>
  );
};
