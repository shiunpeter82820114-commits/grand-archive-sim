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
import { getCachedBackFace, loadTransformMap } from '../utils/transformCards';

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
  durability: {
    labelZh: '耐久度指示物 (Durability)',
    icon: '🔨',
    badgeCls: 'bg-orange-500 text-slate-950 border-orange-300',
    descZh: '武器（Weapon）每次參與攻擊並在傷害步驟計算傷害後會移除 1 個耐久度指示物；耐久度歸 0 時武器將被摧毀。',
  },
  glimmer: {
    labelZh: '微光指示物 (Glimmer)',
    icon: '✨',
    badgeCls: 'bg-cyan-400 text-slate-950 border-cyan-200',
    descZh: '貂蟬（Diao Chan）系列專用指示物。對手回合可橫置英雄並移除等同儲備費用的 Glimmer 指示物，直接從記憶區施放一張 Reaction 法術。',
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
    abilityIndex?: number;
  } | null>(null);
  const [transformsLoaded, setTransformsLoaded] = useState(false);

  useEffect(() => {
    loadTransformMap().then(() => setTransformsLoaded(true));
  }, []);
  const [selectedHandCostIds, setSelectedHandCostIds] = useState<string[]>([]);
  const [selectedReservableIds, setSelectedReservableIds] = useState<string[]>([]);
  const [selectedFloatingIds, setSelectedFloatingIds] = useState<string[]>([]);
  const [selectedTargetId, setSelectedTargetId] = useState<string>('');
  const [attackingSourceId, setAttackingSourceId] = useState<string | null>(null);
  const [selectedWeaponId, setSelectedWeaponId] = useState<string | null>(null);
  const [weaponPickerChampId, setWeaponPickerChampId] = useState<string | null>(null);
  const [viewingLineageChamp, setViewingLineageChamp] = useState<CardInstance | null>(null);
  const [dismissedRevealId, setDismissedRevealId] = useState<string | null>(null);
  const [nameCardQuery, setNameCardQuery] = useState<string>('');
  const [nameCardResults, setNameCardResults] = useState<CardData[]>([]);
  const [nameCardLoading, setNameCardLoading] = useState<boolean>(false);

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
  const pendingNameCardId = gameState?.players[playerId]?.pendingNameCard?.id;
  const pendingNameCardFilter = gameState?.players[playerId]?.pendingNameCard?.filterType;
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

  const [choiceLockId, setChoiceLockId] = useState<string | null>(null);
  useEffect(() => {
    if (pendingChoiceId || pendingNameCardId) {
      setPeekingBoard(false);
    }
    if (pendingChoiceId) {
      setChoiceLockId(pendingChoiceId);
      const t = setTimeout(() => setChoiceLockId((cur) => (cur === pendingChoiceId ? null : cur)), 220);
      return () => clearTimeout(t);
    }
  }, [pendingChoiceId, pendingNameCardId]);

  useEffect(() => {
    if (!pendingNameCardId) {
      setNameCardQuery('');
      setNameCardResults([]);
      return;
    }
    const ctrl = new AbortController();
    const timer = setTimeout(async () => {
      try {
        setNameCardLoading(true);
        const params = new URLSearchParams({ limit: '16' });
        if (nameCardQuery.trim()) params.set('q', nameCardQuery.trim());
        if (pendingNameCardFilter) params.set('type', pendingNameCardFilter);
        const res = await fetch(`/api/cards?${params.toString()}`, { signal: ctrl.signal });
        if (res.ok) {
          const data = (await res.json()) as { items?: CardData[]; cards?: CardData[] };
          setNameCardResults(data.items ?? data.cards ?? []);
        }
      } catch {
        // ignore abort
      } finally {
        setNameCardLoading(false);
      }
    }, 180);
    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
  }, [pendingNameCardId, nameCardQuery, pendingNameCardFilter]);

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

  const hasClientOmnishroud = (u: CardInstance): boolean => {
    const clean = (u.effect ?? '').replace(/\*\*/g, '').replace(/\*(.*?)\*/g, '$1').replace(/\([^)]*\)/g, ' ');
    return /\bOmnishroud\b/i.test(clean);
  };

  const hasClientSpellshroud = (owner: typeof me | null | undefined, u: CardInstance): boolean => {
    if (u.grantedSpellshroudUntilTurn !== undefined && u.grantedSpellshroudUntilTurn >= gameState.turnNumber) {
      return true;
    }
    const clean = (u.effect ?? '').replace(/\*\*/g, '').replace(/\*(.*?)\*/g, '$1').replace(/\([^)]*\)/g, ' ');
    const champ = owner?.field.find((c) => c.instanceId === owner.championInstanceId);
    for (const rawLine of clean.split(/\n+/)) {
      const line = rawLine.trim();
      if (!line || !/\bspellshroud\b/i.test(line)) continue;
      if (/^(?:On Enter|On Attack|On Death|On Leave)\b/i.test(line)) continue;
      if (/until end of turn|until the beginning of/i.test(line)) continue;
      if (/(?:champions you control|other objects you control|your champion and|linked weapon|you have)\s+(?:have|has|gain|gains)\s+spellshroud/i.test(line)) continue;
      if (line.includes(':') && /\[REST\]|\(\d+\)|Banish|Sacrifice|Return/i.test(line.slice(0, line.indexOf(':')))) continue;
      if (/^\[Level (\d+)\+\]/i.test(line)) {
        const reqLv = parseInt(line.match(/^\[Level (\d+)\+\]/i)![1], 10);
        if ((champ?.level ?? 0) < reqLv) continue;
      }
      if (/^\[Class Bonus\]/i.test(line)) {
        if (!champ || !u.classes.some((cls) => champ.classes.includes(cls))) continue;
      }
      return true;
    }
    if (owner) {
      for (const f of owner.field) {
        if (f.slug === 'the-majestic-spirit' && u.types.includes('CHAMPION')) return true;
        if (f.slug === 'tome-of-abyssal-heaven' && f.instanceId !== u.instanceId) return true;
        if (
          f.slug === 'twilight-slime' &&
          champ &&
          f.classes.some((cls) => champ.classes.includes(cls)) &&
          (u.types.includes('CHAMPION') || (f.instanceId !== u.instanceId && u.subtypes.includes('SLIME')))
        ) {
          return true;
        }
      }
    }
    return false;
  };

  const hasClientReservable = (owner: typeof me | null | undefined, u: CardInstance): boolean => {
    if (!owner) return false;
    if (u.grantedReservable) return true;
    if (u.slug === 'dissonant-fractal') {
      return owner.field.filter((x) => x.types.includes('PHANTASIA') && x.instanceId !== u.instanceId).length >= 2;
    }
    const clean = (u.effect ?? '').replace(/\*\*/g, '').replace(/\*(.*?)\*/g, '$1').replace(/\([^)]*\)/g, ' ');
    if (u.slug !== 'cordelia-aurous-kaiser' && u.slug !== 'the-eternal-kingdom') {
      if (/\bReservable\b/i.test(clean)) return true;
    }
    const champ = owner.field.find((c) => c.instanceId === owner.championInstanceId);
    if (
      u.types.includes('TOKEN') &&
      owner.field.some((x) => x.slug === 'cordelia-aurous-kaiser' && champ && x.classes.some((cls) => champ.classes.includes(cls)))
    ) {
      return true;
    }
    if (
      u.types.includes('DOMAIN') &&
      owner.field.some((x) => x.slug === 'the-eternal-kingdom' && champ && x.classes.some((cls) => champ.classes.includes(cls)))
    ) {
      return true;
    }
    return false;
  };

  const getCardTargetReq = (card: CardInstance, mode: 'PLAY_CARD' | 'ACTIVATE_ABILITY' = 'PLAY_CARD') => {
    let text = (card.effect ?? '').replace(/\*\*/g, '').replace(/\*(.*?)\*/g, '$1');
    if (mode === 'PLAY_CARD') {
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
    } else {
      const abLine = text.split(/\n+/).find((line) => {
        const l = line.trim();
        const colonIdx = l.indexOf(':');
        if (colonIdx <= 0 || /^(?:\[[^\]]+\]\s*)*On Enter/i.test(l) || /^Lineage Release\b/i.test(l)) return false;
        const costPart = l.slice(0, colonIdx);
        return /\[REST\]|\bRest\b|\bBanish\b|\bSacrifice\b|\(\d+\)|\(X\)/i.test(costPart);
      });
      text = abLine ?? text;
    }
    // Strip player/opponent targets & stack-activation targets (fixes Enfeebling Orb, Tidal Fractal, Negate cards!)
    const fieldTargetText = text
      .replace(/\btarget\s+(?:opponent|player)s?\b/gi, '')
      .replace(/\bnegate\s+(?:up to one\s+)?target\s+(?:(?:spell|action|ally|non-attack|advanced element|on enter|upkeep|card)\s+)*(?:activation|trigger)s?/gi, '');

    if (!/\btarget\b/i.test(fieldTargetText)) {
      return {
        needsTarget: false,
        required: false,
        labelZh: '',
        shroudBlockedCount: 0,
        candidates: [] as Array<{ u: CardInstance; side: string }>,
      };
    }
    const optional = /up to one target|you may/i.test(fieldTargetText);
    const another = /\banother target\b/i.test(fieldTargetText);
    const subMatch =
      fieldTargetText.match(/target\s+(?!opposing\b|attacking\b)(\w+)\s+ally\b/i) ??
      fieldTargetText.match(/\btarget\s+(Beast|Shenju|Fatebound|Chessman|Horse|Animal|Human|Automaton|Slime)\b/i);
    const reqSubtype = subMatch ? subMatch[1].toUpperCase() : undefined;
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
      (/\btarget\s+(?:\w+\s+)?ally\b/i.test(fieldTargetText) || Boolean(reqSubtype)) &&
      !/champion or ally/i.test(fieldTargetText);
    const champOnly =
      /\btarget\s+champion\b/i.test(fieldTargetText) && !/champion or ally/i.test(fieldTargetText);
    const nonChamp =
      allyItemWeapon || itemOrWeapon || itemOnly || weaponOnly || /\btarget\s+non-champion\b/i.test(fieldTargetText);
    const unitOnly =
      !allyOnly &&
      !champOnly &&
      !nonChamp &&
      !phantasiaOnly &&
      !domainOnly &&
      !regaliaOnly &&
      !tokenOnly &&
      (/\btarget\s+unit\b|champion or ally/i.test(fieldTargetText));

    let allowedTypes: string[] | undefined;
    if (allyItemWeapon) allowedTypes = ['ALLY', 'ITEM', 'WEAPON'];
    else if (itemOrWeapon) allowedTypes = ['ITEM', 'WEAPON'];
    else if (itemOnly) allowedTypes = ['ITEM'];
    else if (weaponOnly) allowedTypes = ['WEAPON'];
    else if (phantasiaOnly) allowedTypes = ['PHANTASIA'];
    else if (domainOnly) allowedTypes = ['DOMAIN'];
    else if (regaliaOnly) allowedTypes = ['REGALIA'];
    else if (tokenOnly) allowedTypes = ['TOKEN'];

    let maxMemoryCost: number | undefined;
    let maxReserveCost: number | undefined;
    const memResMatch = fieldTargetText.match(
      /with memory cost (\d+)(?: or less)?,?\s*or reserve cost (\d+) or less/i
    );
    if (memResMatch) {
      maxMemoryCost = parseInt(memResMatch[1], 10);
      maxReserveCost = parseInt(memResMatch[2], 10);
    }

    const ctrl = /\btarget\b(?:\s+\w+){0,4}\s+(?:unit|ally|allies|champion|object|item|weapon|phantasia|domain)s?\s+you don't control\b|\bopposing\b/i.test(fieldTargetText)
      ? 'OPPONENT'
      : /\btarget\b(?:\s+\w+){0,4}\s+(?:unit|ally|allies|champion|object|item|weapon|phantasia|domain)s?\s+you control\b/i.test(fieldTargetText)
        ? 'SELF'
        : 'ANY';

    const isSpellSource =
      (mode === 'PLAY_CARD' && card.subtypes.includes('SPELL')) ||
      (mode === 'ACTIVATE_ABILITY' && /\bAs a Spell\b/i.test(text));

    let shroudBlockedCount = 0;
    const pool = [
      ...(opp && ctrl !== 'SELF' ? opp.field.map((u) => ({ u, side: '對手', owner: opp })) : []),
      ...(me && ctrl !== 'OPPONENT' ? me.field.map((u) => ({ u, side: '我方', owner: me })) : []),
    ]
      .filter(({ u, owner }) => {
        if (another && u.instanceId === card.instanceId) return false;
        if (allowedTypes && !allowedTypes.some((t) => u.types.includes(t))) return false;
        if (maxMemoryCost !== undefined || maxReserveCost !== undefined) {
          const okMem = maxMemoryCost !== undefined && u.costMemory !== null && u.costMemory <= maxMemoryCost;
          const okRes = maxReserveCost !== undefined && u.costReserve !== null && u.costReserve <= maxReserveCost;
          if (!okMem && !okRes) return false;
        }
        if (allyOnly && !u.types.includes('ALLY')) return false;
        if (champOnly && !u.types.includes('CHAMPION')) return false;
        if (nonChamp && u.types.includes('CHAMPION')) return false;
        if (unitOnly && !u.types.includes('ALLY') && !u.types.includes('CHAMPION')) return false;
        if (reqSubtype && !u.subtypes.includes(reqSubtype)) return false;
        if (hasClientOmnishroud(u) || (isSpellSource && hasClientSpellshroud(owner, u))) {
          shroudBlockedCount++;
          return false;
        }
        return true;
      })
      .map(({ u, side }) => ({ u, side }));

    const labelZh = allyItemWeapon
      ? '盟友、物品或武器'
      : itemOrWeapon
        ? '物品或武器'
        : itemOnly
          ? maxReserveCost !== undefined
            ? `物品（M≤${maxMemoryCost} 或 R≤${maxReserveCost}）`
            : '物品'
          : weaponOnly
            ? '武器'
            : phantasiaOnly
              ? '幻象'
              : domainOnly
                ? '領域'
                : regaliaOnly
                  ? '王權 (Regalia)'
                  : tokenOnly
                    ? '衍生物'
                    : reqSubtype
                      ? `${reqSubtype} 盟友`
                      : allyOnly
                        ? '盟友'
                        : champOnly
                          ? '勇者'
                          : nonChamp
                            ? '非勇者物件'
                            : '場上單位';
    return { needsTarget: true, required: !optional, labelZh, shroudBlockedCount, candidates: pool };
  };

  const getEffectiveCostClient = (card: CardInstance, mode: 'PLAY_CARD' | 'MATERIALIZE'): number => {
    let cost = mode === 'MATERIALIZE' ? (card.costMemory ?? 0) : (card.costReserve ?? 0);
    if (!me) return cost;
    const text = (card.effect ?? '').replace(/\*\*/g, '').replace(/\*(.*?)\*/g, '$1');
    const champ = me.field.find((c) => c.instanceId === me.championInstanceId);
    const isSpell = card.subtypes?.includes('SPELL') ?? false;
    const isAeneanSpell = isSpell && (card.subtypes?.includes('AENEAN') || /\bAenean\b/i.test(card.name ?? ''));
    const elysianBonus =
      isAeneanSpell &&
      me.field.some((f) => /\bElysian Aura\b/i.test((f.effect ?? '').replace(/\*\*/g, '').replace(/\([^)]*\)/g, ' ')))
        ? 2
        : 0;
    const effectiveLv = (champ?.level ?? 0) + (isSpell ? (champ?.counters?.['empower'] ?? 0) : 0) + elysianBonus;
    const targetVerb = mode === 'MATERIALIZE' ? 'materialize' : 'activate';

    if (mode === 'PLAY_CARD' && /\bAenean Progression\b/i.test(text.replace(/\([^)]*\)/g, ' '))) {
      cost += 2 * (me.aeneanProgressionCount ?? 0);
    }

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
        } else if (/^Damage (\d+)\+$/i.test(tag)) {
          const dmg = parseInt(tag.match(/^Damage (\d+)\+$/i)![1], 10);
          if ((champ?.damage ?? 0) < dmg) { ok = false; break; }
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

    // Cost increases from Jianyu, Fate's Premonition, Kingdom's Divide, Chains of Absolution, Dawn of Ashes
    if (mode === 'PLAY_CARD' && gameState) {
      const lowName = card.name.toLowerCase();
      for (const pid of gameState.playerOrder) {
        const pl = gameState.players[pid];
        if (!pl) continue;
        for (const f of pl.field) {
          if (f.slug === 'jianyu-fates-premonition' && f.chosenCardName) {
            if (f.chosenCardName.toLowerCase() === lowName) {
              const phanCnt = pl.field.filter((u) => u.types.includes('PHANTASIA')).length;
              cost += 2 + phanCnt;
            }
          }
          if (f.slug === 'dawn-of-ashes' && !card.elements.some((e) => e.toUpperCase() === 'NORM')) {
            cost += 1;
          }
        }
      }
      for (const tax of gameState.namedCardTaxes ?? []) {
        if (tax.cardName.toLowerCase() !== lowName) continue;
        if (tax.affectedPlayerId && tax.affectedPlayerId !== me.id) continue;
        if (tax.banishedCardInstanceId) {
          const stillBanished = gameState.playerOrder.some((pid) =>
            gameState.players[pid].banishment.some((b) => b.instanceId === tax.banishedCardInstanceId)
          );
          if (!stillBanished) continue;
        }
        cost += tax.extraCost;
      }
    }
    return Math.max(0, cost);
  };

  const startPlayCard = (card: CardInstance, overrideCost?: number) => {
    const cost = overrideCost !== undefined ? overrideCost : getEffectiveCostClient(card, 'PLAY_CARD');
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

  const getLineageReleaseMeta = (lc: CardInstance): {
    canTrigger: boolean;
    isUrgentNegate: boolean;
    summaryZh: string;
    reasonZh: string;
  } => {
    const lt = (lc.effect ?? '').replace(/\*\*/g, '').replace(/\*(.*?)\*/g, '$1');
    const m = lt.match(/Lineage Release\s*[—:-]\s*([^\n]+)/i);
    if (!m || !me) {
      return { canTrigger: false, isUrgentNegate: false, summaryZh: '', reasonZh: '' };
    }
    if (lc.slug === 'guo-jia-blessed-scion') {
      const fateIds = new Set(
        me.field
          .filter(
            (u) =>
              u.subtypes.includes('FATESTONE') ||
              u.subtypes.includes('FATEBOUND') ||
              /fatestone|fatebound/i.test(u.name)
          )
          .map((u) => u.instanceId)
      );
      const hasMatch =
        gameState.stack.length > 0 &&
        gameState.stack.some(
          (it) =>
            it.targetIds.some((t) => fateIds.has(t)) ||
            (fateIds.size > 0 &&
              it.controllerId !== me.id &&
              it.targetIds.length === 0 &&
              /\b(fatestone|fatebound|all non-champion|all items|all allies|destroy all)\b/i.test(
                it.cardSnapshot?.effect ?? ''
              ))
        );
      return {
        canTrigger: hasMatch,
        isUrgentNegate: hasMatch,
        summaryZh: '反擊以你控制的 Fatestone / Fatebound 為目標的牌或觸發',
        reasonZh:
          gameState.stack.length === 0
            ? '目前堆疊為空（待對手使用以你命石／命縛為目標的效果時可即時觸發）'
            : hasMatch
              ? '堆疊上有以你 Fatestone / Fatebound 為目標的效果，可立即反擊！'
              : '目前堆疊上沒有以你 Fatestone / Fatebound 為目標的效果',
      };
    }
    if (lc.slug === 'ciel-omenbringer') {
      const omens = me.banishment.filter((b) => (b.counters?.['omen'] ?? 0) > 0).length;
      return {
        canTrigger: omens >= 6,
        isUrgentNegate: false,
        summaryZh: '啟動你的 1 張 Omen（需至少 6 張 Omen）',
        reasonZh: omens >= 6 ? `目前已有 ${omens} 張 Omen，可立即發動！` : `目前 Omen 數不足（${omens}/6）`,
      };
    }
    if (/^spirit-of-serene-/i.test(lc.slug)) {
      return { canTrigger: true, isUrgentNegate: false, summaryZh: '回復 6 點生命 (Recover 6)', reasonZh: '可隨時發動' };
    }
    if (lc.slug === 'spirit-of-purity') {
      return { canTrigger: true, isUrgentNegate: false, summaryZh: '雙方各從墓地放逐 2 張牌', reasonZh: '可隨時發動' };
    }
    if (lc.slug === 'diana-keen-huntress') {
      return { canTrigger: true, isUrgentNegate: false, summaryZh: '從物質牌組物質化 1 張 Gun', reasonZh: '可隨時發動' };
    }
    if (lc.slug === 'alice-distorted-queen') {
      return { canTrigger: true, isUrgentNegate: false, summaryZh: '回復 2+血脈張數 點生命', reasonZh: '可隨時發動' };
    }
    if (lc.slug === 'alice-golden-queen') {
      return { canTrigger: true, isUrgentNegate: false, summaryZh: '清醒 Chessman 盟友本回合防止 3 點傷害', reasonZh: '可隨時發動' };
    }
    const needsStack = /\bnegate\b/i.test(m[1]);
    return {
      canTrigger: !needsStack || gameState.stack.length > 0,
      isUrgentNegate: needsStack && gameState.stack.length > 0,
      summaryZh: m[1].trim(),
      reasonZh: needsStack && gameState.stack.length === 0 ? '需堆疊上有目標' : '可隨時發動',
    };
  };

  const getAvailableLineageReleases = (): Array<{
    champ: CardInstance;
    innerCard: CardInstance;
    summaryZh: string;
    isUrgentNegate: boolean;
  }> => {
    if (!me || isSpectator || !isMyPriority) return [];
    const champ = me.field.find((c) => c.instanceId === me.championInstanceId);
    if (!champ || !champ.lineageCards || champ.lineageCards.length <= 1) return [];
    const inner = champ.lineageCards.slice(0, -1);
    const ready: Array<{ champ: CardInstance; innerCard: CardInstance; summaryZh: string; isUrgentNegate: boolean }> = [];
    for (let i = inner.length - 1; i >= 0; i--) {
      const lc = inner[i];
      if (!/Lineage Release/i.test(lc.effect ?? '')) continue;
      const meta = getLineageReleaseMeta(lc);
      if (meta.canTrigger) {
        ready.push({ champ, innerCard: lc, summaryZh: meta.summaryZh, isUrgentNegate: meta.isUrgentNegate });
      }
    }
    return ready;
  };

  const getActivationInfos = (
    unit: CardInstance
  ): Array<{ cost: number; label: string; abilityIndex: number; effectClause: string; lineageCardInstanceId?: string }> => {
    const out: Array<{ cost: number; label: string; abilityIndex: number; effectClause: string; lineageCardInstanceId?: string }> = [];
    // Check Lineage Release on inner lineage of Champion (e.g. Guo Jia, Blessed Scion under Lv.3 Guo Jia, Heaven's Favored)
    if (unit.types.includes('CHAMPION') && unit.lineageCards && unit.lineageCards.length > 1) {
      const inner = unit.lineageCards.slice(0, -1);
      for (let i = inner.length - 1; i >= 0; i--) {
        const lc = inner[i];
        const lt = (lc.effect ?? '').replace(/\*\*/g, '').replace(/\*(.*?)\*/g, '$1');
        const m = lt.match(/Lineage Release\s*[—:-]\s*([^\n]+)/i);
        if (m) {
          const meta = getLineageReleaseMeta(lc);
          if (meta.canTrigger) {
            const shortName = (lc.nameZh || lc.name).split(/[,，\s]/)[0];
            out.push({
              cost: 0,
              label: `⚡ 血脈解放(${shortName})`,
              abilityIndex: out.length,
              effectClause: m[1],
              lineageCardInstanceId: lc.instanceId,
            });
          }
        }
      }
    }
    const text = (unit.effect ?? '').replace(/\*\*/g, '').replace(/\*(.*?)\*/g, '$1');
    const escaped = unit.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const norm = text.replace(new RegExp(escaped, 'g'), 'CARDNAME');
    if (
      unit.types.includes('CHAMPION') &&
      (unit.slug === 'diao-chan-enchantress' ||
        unit.lineage?.includes('Diao Chan, Enchantress') ||
        /Inherited Effect\s*[—-]\s*\[REST\]:\s*Activate a Reaction Spell card from your memory/i.test(norm))
    ) {
      if (!isMyTurn) {
        out.push({ cost: 0, label: '發動(0)', abilityIndex: out.length, effectClause: 'DIAO_CHAN_MEMORY_SPELL' });
      }
    }
    const champ = me?.field.find((c) => c.instanceId === me.championInstanceId);
    let parsedIdx = out.length;
    for (const rawLine of norm.split(/\n+/)) {
      const line = rawLine.trim();
      if (!line || /^(?:On Enter|On Attack|On Death|On Hit|On Leave)\b/i.test(line)) continue;
      if (/^Lineage Release\b/i.test(line)) continue;
      // Check [Class Bonus] / [Guo Jia Bonus] / [Level N+] prefixes
      let checkLine = line;
      let bonusOk = true;
      while (/^\[([^\]]+)\]/.test(checkLine)) {
        const bm = checkLine.match(/^\[([^\]]+)\]\s*/)!;
        const tag = bm[1].trim();
        checkLine = checkLine.slice(bm[0].length);
        if (/^Class Bonus$/i.test(tag)) {
          if (!champ || !unit.classes.some((cls) => champ.classes.includes(cls))) { bonusOk = false; break; }
        } else if (/^Level (\d+)\+$/i.test(tag)) {
          const lv = parseInt(tag.match(/^Level (\d+)\+$/i)![1], 10);
          if ((champ?.level ?? 0) < lv) { bonusOk = false; break; }
        } else if (/^(.+) Bonus$/i.test(tag)) {
          const who = tag.match(/^(.+) Bonus$/i)![1].trim();
          if (!champ || !new RegExp(who.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i').test(champ.name)) { bonusOk = false; break; }
        }
      }
      if (!bonusOk) continue;

      const colonIdx = line.indexOf(':');
      if (colonIdx <= 0) continue;
      const costPart = line.slice(0, colonIdx);
      const effectPart = line.slice(colonIdx + 1).trim();
      const hasRest = /\[REST\]|\bRest CARDNAME\b/i.test(costPart);
      const hasBanish = /\bBanish CARDNAME\b/i.test(costPart);
      const hasSac = /\bSacrifice CARDNAME\b/i.test(costPart);
      const numMatch = costPart.match(/\((\d+)\)/);
      if (!hasRest && !hasBanish && !hasSac && !numMatch) continue;

      // Mirror backend skipping of once-only abilities already used (e.g. Fabled Emerald Fatestone suppress!)
      const onceOnly = /Activate this ability only once\.(?!\s*per turn)/i.test(effectPart) && !/once per turn/i.test(effectPart);
      if (onceOnly && (unit.abilityActivationCount ?? 0) >= 1) continue;

      // Mirror backend buff-counter threshold (e.g. Craggy Fatestone)
      const selfCtrReq = effectPart.match(
        /Activate this ability only if there are (a|an|one|two|three|four|five|six|\d+) or more (\w+) counters? on CARDNAME/i
      );
      if (selfCtrReq) {
        const wordMap: Record<string, number> = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6 };
        const needCtr = wordMap[selfCtrReq[1].toLowerCase()] ?? parseInt(selfCtrReq[1], 10);
        if ((unit.counters?.[selfCtrReq[2].toLowerCase()] ?? 0) < needCtr) continue;
      }

      if (me) {
        const phanReq = effectPart.match(/Activate this ability only if you control (a|an|one|two|three|four|five|\d+) or more phantasias/i);
        if (phanReq) {
          const wordMap: Record<string, number> = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5 };
          const need = wordMap[phanReq[1].toLowerCase()] ?? parseInt(phanReq[1], 10);
          if (me.field.filter((x) => x.types.includes('PHANTASIA')).length < need) continue;
        }
      }
      const thisIdx = parsedIdx++;
      let cost = numMatch ? parseInt(numMatch[1], 10) : 0;
      if (/This ability costs \(?LV\)? less to activate/i.test(effectPart)) {
        cost = Math.max(0, cost - (champ?.level ?? 0));
      }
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
      const remMatch = effectPart.match(
        /remove (a|an|one|two|three|four|five|six|seven|eight|nine|ten|\d+) (\w+) counters? from your champion/i
      );
      if (remMatch && me) {
        const wordMap: Record<string, number> = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
        const req = wordMap[remMatch[1].toLowerCase()] ?? parseInt(remMatch[1], 10);
        const have = champ?.counters[remMatch[2].toLowerCase()] ?? 0;
        if (have < req) continue;
      }
      if (/at slow speed/i.test(effectPart) && (!isMyTurn || gameState.phase !== 'MAIN' || gameState.stack.length > 0)) {
        continue;
      }
      const isTransform = /\btransform\b/i.test(effectPart);
      out.push({
        cost,
        label: isTransform ? (cost > 0 ? `🔄 翻面(${cost})` : '🔄 翻面') : `發動(${cost})`,
        abilityIndex: thisIdx,
        effectClause: effectPart,
      });
    }
    return out;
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
        abilityIndex: pendingPlay.abilityIndex ?? 0,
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
    const unitOwner = isOpponent ? opp : me;
    const isReservableReady = !unit.rested && hasClientReservable(unitOwner, unit);
    const hasLineageHistory = isChampion && (unit.lineageCards?.length ?? 0) > 1;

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
              ...(selectedWeaponId ? { weaponInstanceId: selectedWeaponId } : {}),
            });
            setAttackingSourceId(null);
            setSelectedWeaponId(null);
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
          {hasLineageHistory && (
            <button
              onClick={(e) => {
                e.stopPropagation();
                setViewingLineageChamp(unit);
              }}
              title="檢視此英雄的 1、2 等歷史血脈卡面與效果"
              className="absolute left-1 top-5 rounded bg-purple-600/95 px-1 py-0.5 text-[9px] font-bold text-white shadow hover:bg-purple-500"
            >
              📜 血脈
            </button>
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
          {transformsLoaded && getCachedBackFace(unit.slug) && (
            <span
              title="雙面轉化卡（懸停或點擊可隨時檢視正反面）"
              className="absolute right-1 top-1 rounded bg-amber-500/90 px-1 py-0.5 text-[9px] font-extrabold text-slate-950 shadow"
            >
              🔄雙面
            </span>
          )}
          {(() => {
            const kwText = (unit.effect ?? '').replace(/\*\*/g, '').replace(/\*(.*?)\*/g, '$1').replace(/\([^)]*\)/g, ' ');
            const isStealth =
              /\bStealth\b/i.test(kwText) ||
              (unit.grantedStealthUntilTurn !== undefined && unit.grantedStealthUntilTurn >= gameState.turnNumber);
            const isTaunt = /\bTaunt\b/i.test(kwText);
            const isIntercept = /\bIntercept\b/i.test(kwText);
            const isShroud = hasClientOmnishroud(unit) || hasClientSpellshroud(unitOwner, unit);
            const isTrueSight = /\bTrue Sight\b/i.test(kwText);
            if (!isStealth && !isTaunt && !isIntercept && !isShroud && !isTrueSight && !isReservableReady && !unit.distant && !unit.fostered && !(unit.doubleOnAttackUntilTurn !== undefined && unit.doubleOnAttackUntilTurn >= gameState.turnNumber)) return null;
            return (
              <div className="absolute bottom-1 right-1 flex flex-wrap justify-end gap-0.5">
                {unit.doubleOnAttackUntilTurn !== undefined && unit.doubleOnAttackUntilTurn >= gameState.turnNumber && (
                  <span className="rounded bg-amber-500/95 px-1 py-0.5 text-[9px] font-black text-slate-950 shadow ring-1 ring-amber-200">
                    ⚡{1 + (unit.onAttackExtraTriggers ?? 1)}×攻擊觸發
                  </span>
                )}
                {unit.distant && (
                  <span className="rounded bg-violet-600/95 px-1 py-0.5 text-[9px] font-bold text-white shadow">
                    🏹 遠距
                  </span>
                )}
                {unit.fostered && (
                  <span className="rounded bg-lime-600/95 px-1 py-0.5 text-[9px] font-bold text-white shadow">
                    🌱 培育
                  </span>
                )}
                {isReservableReady && (
                  <span className="rounded bg-cyan-600/95 px-1 py-0.5 text-[9px] font-bold text-white shadow">
                    💧 可抵費
                  </span>
                )}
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
                    {hasClientOmnishroud(unit) ? '🌟 萬象護罩' : '✨ 法術護罩'}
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
        {unit.chosenCardName && (
          <div className="border-t border-amber-500/40 bg-amber-950/80 px-1 py-0.5 text-[9px] font-bold text-amber-200 truncate">
            🏷️ 宣告：{unit.chosenCardName}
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
                  if (attackingSourceId === unit.instanceId) {
                    setAttackingSourceId(null);
                    setSelectedWeaponId(null);
                    return;
                  }
                  if (isChampion && me) {
                    const weapons = me.field.filter(
                      (w) =>
                        w.types.includes('WEAPON') &&
                        (w.durability === null || (w.counters?.['durability'] ?? w.durability) > 0)
                    );
                    if (weapons.length > 0) {
                      setWeaponPickerChampId(unit.instanceId);
                      return;
                    }
                  }
                  setSelectedWeaponId(null);
                  setAttackingSourceId(unit.instanceId);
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
              getActivationInfos(unit).map((actInfo) => (
                <button
                  key={`${actInfo.abilityIndex}-${actInfo.lineageCardInstanceId ?? ''}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    const isLR = actInfo.label.includes('血脈解放');
                    const isPureTransform = actInfo.label.includes('翻面');
                    const needsAbTarget = !isLR && !isPureTransform && /\btarget\b/i.test(actInfo.effectClause.replace(/\btarget (?:opponent|player)s?\b/gi, '')) && getCardTargetReq(unit, 'ACTIVATE_ABILITY').needsTarget;
                    if (actInfo.cost === 0 && !needsAbTarget) {
                      setHoveredCard(null);
                      sendAction({
                        type: 'ACTIVATE_ABILITY',
                        cardInstanceId: unit.instanceId,
                        abilityIndex: actInfo.abilityIndex,
                        ...(actInfo.lineageCardInstanceId ? { lineageCardInstanceId: actInfo.lineageCardInstanceId } : {}),
                      });
                    } else {
                      setHoveredCard(null);
                      setSelectedHandCostIds([]);
                      setSelectedReservableIds([]);
                      setSelectedFloatingIds([]);
                      setSelectedTargetId('');
                      setPeekingBoard(false);
                      setPendingPlay({
                        mode: 'ACTIVATE_ABILITY',
                        card: unit,
                        requiredCost: actInfo.cost,
                        abilityIndex: actInfo.abilityIndex,
                      });
                    }
                  }}
                  className={`flex-1 py-0.5 font-bold ${
                    actInfo.label.includes('翻面')
                      ? 'bg-amber-500/25 text-amber-200 hover:bg-amber-500/40'
                      : 'text-amber-300 hover:bg-amber-500/20'
                  }`}
                >
                  {actInfo.label}
                </button>
              ))}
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
      {/* Main Board (9 cols on desktop, full width stack on mobile) — fills full height with enlarged opponent & player battlefields */}
      <div
        className={`flex flex-col gap-2 rounded-xl border border-slate-800 bg-slate-900/50 ${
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

        {/* Opponent Area (expanded flex-1 battlefield — no wasted vertical gap!) */}
        {opp && (
          <div
            className={`flex flex-1 min-h-[205px] flex-col gap-2.5 rounded-xl border p-3 transition ${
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
                {gameState.botThought && opp.id.startsWith('bot-') && (
                  <span className="inline-flex items-center gap-1 rounded-full border border-sky-400/40 bg-sky-950/70 px-2.5 py-0.5 text-[10px] font-medium text-sky-200 shadow">
                    <Bot className="h-3 w-3 text-sky-300" />
                    <span className="font-bold text-sky-300">[{gameState.botThought.strategy}]</span>
                    <span>{gameState.botThought.textZh}</span>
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
            <div className="flex flex-1 flex-wrap items-start gap-2.5 overflow-x-auto pb-1">
              {opp.field.map((u) => renderFieldUnit(u, true))}
            </div>
          </div>
        )}

        {/* Center: High-Contrast Prominent Turn Ownership + Visual Phase Stepper + Stack + Priority */}
        <div
          className={`flex flex-col gap-2.5 rounded-2xl border-2 px-4 py-3 shadow-xl transition ${
            isMyTurn
              ? 'border-emerald-400/80 bg-gradient-to-r from-emerald-950/80 via-[#0e2238] to-teal-950/80 ring-2 ring-emerald-400/25'
              : 'border-rose-500/80 bg-gradient-to-r from-rose-950/80 via-[#1f1028] to-rose-950/80 ring-2 ring-rose-500/25'
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex flex-wrap items-center gap-2.5">
              <span
                className={`inline-flex items-center gap-2 rounded-xl px-3.5 py-1.5 text-base font-black tracking-wide shadow-lg ${
                  isMyTurn
                    ? 'bg-emerald-500 text-slate-950 ring-2 ring-emerald-200/70'
                    : 'bg-rose-600 text-white ring-2 ring-rose-300/70'
                }`}
              >
                <span>第 {gameState.turnNumber} 回合</span>
                <span className="opacity-60">·</span>
                <span>{isMyTurn ? '🟢 你的回合' : '🔴 對手回合'}</span>
              </span>
              <span className="inline-flex items-center gap-1.5 rounded-xl border-2 border-amber-400 bg-amber-400/20 px-3.5 py-1.5 text-base font-black text-amber-200 shadow-md">
                📍 {PHASE_LABELS[gameState.phase] ?? gameState.phase}
              </span>
              <span
                className={`rounded-lg border px-2.5 py-1 text-xs font-extrabold ${
                  isMyPriority
                    ? 'border-cyan-400/70 bg-cyan-500/20 text-cyan-200'
                    : 'border-slate-700 bg-slate-900/70 text-slate-400'
                }`}
              >
                {isMyPriority ? '⚡ 你的響應時機' : '⏳ 等待對手行動'}
              </span>
              {attackingSourceId && (
                <span className="animate-pulse rounded-lg bg-rose-500/30 px-2.5 py-1 text-xs font-bold text-rose-100 ring-1 ring-rose-400">
                  {selectedWeaponId
                    ? `⚔️ 已選擇武器「${me?.field.find((w) => w.instanceId === selectedWeaponId)?.nameZh ?? '武器'}」，請點選對手攻擊目標`
                    : '⚔️ 請點選對手的英雄或隨從作為攻擊目標'}
                </span>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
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

          {/* High-Visibility Turn Phase Stepper */}
          <div className="flex flex-wrap items-center gap-1.5 border-t border-white/10 pt-2">
            {(
              [
                { id: 'WAKE_UP', label: '1. 甦醒', sub: 'Wake Up' },
                { id: 'MATERIALIZE', label: '2. 物質化', sub: 'Materialize' },
                { id: 'RECOLLECTION', label: '3. 回憶', sub: 'Recollection' },
                { id: 'DRAW', label: '4. 抽牌', sub: 'Draw' },
                { id: 'MAIN', label: '5. 主要階段', sub: 'Main' },
                { id: 'END', label: '6. 結束', sub: 'End' },
              ] as const
            ).map((step, idx, arr) => {
              const isCombat =
                gameState.phase === 'COMBAT_ATTACK' ||
                gameState.phase === 'COMBAT_DEFEND' ||
                gameState.phase === 'COMBAT_DAMAGE';
              const activePhase = isCombat ? 'MAIN' : gameState.phase;
              const currentIdx = arr.findIndex((p) => p.id === activePhase);
              const isCurrent = step.id === activePhase;
              const isDone = currentIdx > idx;
              return (
                <React.Fragment key={step.id}>
                  <span
                    className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-extrabold transition ${
                      isCurrent
                        ? isCombat
                          ? 'bg-rose-500 text-white shadow-md ring-2 ring-rose-300'
                          : 'scale-105 bg-amber-400 text-slate-950 shadow-md ring-2 ring-amber-200'
                        : isDone
                          ? 'bg-slate-800/60 text-slate-500 line-through'
                          : 'bg-slate-900/70 text-slate-300 border border-slate-700/70'
                    }`}
                  >
                    <span>{step.label}</span>
                    {isCurrent && <span className="text-[10px] opacity-85">({step.sub})</span>}
                  </span>
                  {idx < arr.length - 1 && (
                    <span className="text-[10px] text-slate-600">▸</span>
                  )}
                </React.Fragment>
              );
            })}
            {(gameState.phase === 'COMBAT_ATTACK' ||
              gameState.phase === 'COMBAT_DEFEND' ||
              gameState.phase === 'COMBAT_DAMAGE') && (
              <span className="ml-1 inline-flex animate-pulse items-center gap-1 rounded-lg border border-rose-300 bg-rose-600 px-3 py-1 text-xs font-black text-white shadow-lg">
                <Swords className="h-3.5 w-3.5" />
                {PHASE_LABELS[gameState.phase] ?? '戰鬥階段'}
              </span>
            )}
          </div>

          {/* Prominent Lineage Release Quick-Action Bar (Impossible to miss when Guo Jia Lv.2 or any Inner Lineage Release is ready!) */}
          {(() => {
            const readyLRs = getAvailableLineageReleases();
            if (readyLRs.length === 0) return null;
            return (
              <div className="flex flex-wrap items-center gap-2 rounded-xl border-2 border-amber-400/90 bg-gradient-to-r from-purple-950/90 via-amber-950/70 to-purple-950/90 px-3 py-2 shadow-lg">
                <span className="text-xs font-black text-amber-300">
                  ⚡ 可發動血脈解放 (Lineage Release)：
                </span>
                {readyLRs.map((lr) => (
                  <button
                    key={lr.innerCard.instanceId}
                    onClick={() =>
                      sendAction({
                        type: 'ACTIVATE_ABILITY',
                        cardInstanceId: lr.champ.instanceId,
                        lineageCardInstanceId: lr.innerCard.instanceId,
                      })
                    }
                    className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-black shadow transition ${
                      lr.isUrgentNegate
                        ? 'animate-pulse bg-amber-400 text-slate-950 hover:bg-amber-300 ring-2 ring-amber-200'
                        : 'bg-purple-500 text-white hover:bg-purple-400'
                    }`}
                  >
                    <span>⚡ 放逐 {lr.innerCard.nameZh || lr.innerCard.name}</span>
                    <span className="opacity-80">— {lr.summaryZh}</span>
                  </button>
                ))}
              </div>
            );
          })()}
        </div>

        {/* Player Field + Memory + Zones */}
        {me && (
          <div
            className={`flex flex-1 flex-col justify-between gap-2 rounded-xl border p-3 transition ${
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
        <div className="pointer-events-none fixed inset-x-0 top-20 z-50 flex justify-center px-4">
          <div
            className={`rounded-2xl border-2 px-8 py-4 text-center shadow-2xl backdrop-blur-md transition ${
              turnBanner.isMine
                ? 'border-emerald-400 bg-emerald-950/95 text-emerald-200 ring-4 ring-emerald-400/30'
                : 'border-rose-500 bg-rose-950/95 text-rose-200 ring-4 ring-rose-500/30'
            }`}
          >
            <div className="text-2xl font-black tracking-wider">
              {turnBanner.isMine ? '🟢' : '🔴'} 第 {turnBanner.turn} 回合 — {turnBanner.playerName}{' '}
              {turnBanner.isMine ? '【你的回合】' : '【對手回合】'}
            </div>
            {turnBanner.diceText && (
              <div className="mt-1.5 text-sm font-bold text-amber-300">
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
                        {c.zone === 'graveyard' &&
                          c.ownerId === playerId &&
                          (() => {
                            const epM = (c.effect ?? '').replace(/\*\*/g, '').match(/\bEphemerate\s*[—:-]\s*\((\d+)\)/i);
                            if (!epM) return null;
                            const epCost = parseInt(epM[1], 10);
                            return (
                              <button
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setViewingZone(null);
                                  startPlayCard(c, epCost);
                                }}
                                className="mt-2 w-full rounded bg-purple-600 py-1 text-[11px] font-bold text-white hover:bg-purple-500"
                              >
                                ⚡ 從墓地 Ephemerate (費用 R:{epCost})
                              </button>
                            );
                          })()}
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
                    {card.preserved ? (
                      <div className="text-[10px] font-bold text-emerald-300">
                        📦 Preserved（可免費拿回手牌）
                      </div>
                    ) : (
                      <div className="text-[10px] text-purple-300">
                        Memory 費用: {getEffectiveMemoryCost(card)}{' '}
                        {getEffectiveMemoryCost(card) !== (card.costMemory ?? 0) && (
                          <span className="text-emerald-400">(原 {card.costMemory ?? 0})</span>
                        )}{' '}
                        {card.level !== null ? `· Lv.${card.level}` : ''}
                      </div>
                    )}
                    {((isMyTurn && gameState.phase === 'MATERIALIZE' && !me.materializedThisTurn) ||
                      (me.pendingMaterialize ?? 0) > 0 ||
                      (isMyTurn &&
                        gameState.phase === 'MAIN' &&
                        gameState.stack.length === 0 &&
                        /activate this card from your material deck/i.test(card.effect ?? ''))) && (
                      <button
                        onClick={() => {
                          if (card.preserved) {
                            setShowMaterialModal(false);
                            sendAction({ type: 'MATERIALIZE', cardInstanceId: card.instanceId });
                          } else {
                            startMaterialize(card);
                          }
                        }}
                        className="mt-2 w-full rounded bg-purple-600 py-1 text-[11px] font-bold text-white hover:bg-purple-500"
                      >
                        {card.preserved
                          ? '拿回手牌 (Preserved)'
                          : /activate this card from your material deck/i.test(card.effect ?? '') &&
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
                    <div className="flex flex-wrap items-center gap-2 text-xs font-bold text-rose-300">
                      <span>
                        ① 選擇效果目標（{req.labelZh}）：
                      </span>
                      {req.required && (
                        <span className="rounded bg-rose-500/25 px-1.5 py-0.5 text-[10px] font-bold text-rose-200">
                          必選
                        </span>
                      )}
                      {req.shroudBlockedCount > 0 && (
                        <span className="rounded bg-teal-600/30 px-2 py-0.5 text-[10px] font-semibold text-teal-200">
                          ✨ 場上有 {req.shroudBlockedCount} 個單位因「法術護罩 / 萬象護罩」不可成為目標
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
                    ② 支付儲備費用（已選 {selectedHandCostIds.length + selectedReservableIds.length + selectedFloatingIds.length} / {pendingPlay.requiredCost} 點，不可超過）：
                  </div>

                  {/* Kindle N: Banish up to N FIRE cards from Graveyard to pay Reserve cost */}
                  {pendingPlay.mode === 'PLAY_CARD' &&
                    (() => {
                      const km = (pendingPlay.card.effect ?? '')
                        .replace(/\*\*/g, '')
                        .replace(/\([^)]*\)/g, ' ')
                        .match(/\bKindle (\d+)\b/i);
                      const kLimit = km ? parseInt(km[1], 10) : 0;
                      if (kLimit <= 0) return null;
                      const fireGy = me.graveyard.filter((g) =>
                        g.elements.some((e) => e.toUpperCase() === 'FIRE')
                      );
                      if (fireGy.length === 0) return null;
                      return (
                        <div className="space-y-2 rounded-lg border border-orange-500/40 bg-orange-950/25 p-2.5">
                          <div className="text-xs font-bold text-orange-300">
                            🔥 Kindle {kLimit}：可從墓地放逐至多 {kLimit} 張火屬性牌抵扣 1 點儲備費用（已選 {selectedFloatingIds.length} 張）：
                          </div>
                          <div className="grid grid-cols-3 gap-2 sm:grid-cols-5">
                            {fireGy.map((g) => {
                              const picked = selectedFloatingIds.includes(g.instanceId);
                              const totalSel = selectedHandCostIds.length + selectedReservableIds.length + selectedFloatingIds.length;
                              return (
                                <div
                                  key={g.instanceId}
                                  onClick={() =>
                                    setSelectedFloatingIds((prev) =>
                                      picked
                                        ? prev.filter((id) => id !== g.instanceId)
                                        : prev.length < kLimit && totalSel < pendingPlay.requiredCost
                                          ? [...prev, g.instanceId]
                                          : prev
                                    )
                                  }
                                  className={`cursor-pointer overflow-hidden rounded-lg border p-1.5 transition ${
                                    picked
                                      ? 'border-orange-400 bg-orange-500/25 ring-2 ring-orange-400/70'
                                      : 'border-slate-700 bg-slate-950 hover:border-orange-400/60'
                                  }`}
                                >
                                  <div className="aspect-[63/88] w-full overflow-hidden rounded bg-slate-950">
                                    {g.imageUrl && (
                                      <img src={g.imageUrl} alt={g.name} className="h-full w-full object-contain" />
                                    )}
                                  </div>
                                  <div className="mt-1 truncate text-[11px] font-bold text-slate-100">
                                    {g.nameZh || g.name}
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      );
                    })()}

                  {/* Reservable Objects on Field (with card art & clear 1-click toggle) */}
                  {me.field.some(
                    (f) =>
                      !f.rested &&
                      f.instanceId !== pendingPlay.card.instanceId &&
                      hasClientReservable(me, f)
                  ) && (
                    <div className="space-y-2 rounded-lg border border-cyan-500/40 bg-cyan-950/25 p-2.5">
                      <div className="text-xs font-bold text-cyan-300">
                        💧 可橫置場上「Reservable」物件抵扣 1 點儲備費用（已選 {selectedReservableIds.length} 個）：
                      </div>
                      <div className="grid grid-cols-3 gap-2 sm:grid-cols-5">
                        {me.field
                          .filter(
                            (f) =>
                              !f.rested &&
                              f.instanceId !== pendingPlay.card.instanceId &&
                              hasClientReservable(me, f)
                          )
                          .map((f) => {
                            const picked = selectedReservableIds.includes(f.instanceId);
                            const totalSelected = selectedHandCostIds.length + selectedReservableIds.length + selectedFloatingIds.length;
                            return (
                              <div
                                key={f.instanceId}
                                onMouseEnter={() => setHoveredCard(f)}
                                onMouseLeave={() => setHoveredCard(null)}
                                onClick={() =>
                                  setSelectedReservableIds((prev) =>
                                    picked
                                      ? prev.filter((id) => id !== f.instanceId)
                                      : totalSelected < pendingPlay.requiredCost
                                        ? [...prev, f.instanceId]
                                        : prev
                                  )
                                }
                                className={`cursor-pointer overflow-hidden rounded-lg border p-1.5 transition ${
                                  picked
                                    ? 'border-cyan-400 bg-cyan-500/25 ring-2 ring-cyan-400/70'
                                    : 'border-slate-700 bg-slate-950 hover:border-cyan-400/60'
                                }`}
                              >
                                <div className="aspect-[63/88] w-full overflow-hidden rounded bg-slate-950">
                                  {f.imageUrl && (
                                    <img
                                      src={f.imageUrl}
                                      alt={f.name}
                                      className="h-full w-full object-contain"
                                    />
                                  )}
                                </div>
                                <div className="mt-1 truncate text-[11px] font-bold text-slate-100">
                                  {f.nameZh || f.name}
                                </div>
                                <div className="text-[10px] font-semibold text-cyan-300">
                                  {picked ? '✓ 已選橫置 (-1 費)' : '點擊橫置 (-1 費)'}
                                </div>
                              </div>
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
                        const totalSelected = selectedHandCostIds.length + selectedReservableIds.length + selectedFloatingIds.length;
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
                    : selectedHandCostIds.length + selectedReservableIds.length + selectedFloatingIds.length !== pendingPlay.requiredCost) ||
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

      {/* Floating Return Bar when peeking board during Choice / DeckView / NameCard */}
      {(me?.pendingChoice || me?.pendingDeckView || me?.pendingNameCard) && !pendingPlay && peekingBoard && (
        <div className="fixed bottom-4 left-1/2 z-50 flex -translate-x-1/2 items-center gap-4 rounded-2xl border border-[#4fd1c2] bg-[#111b38]/95 px-5 py-3 shadow-2xl">
          <span className="text-xs font-bold text-[#4fd1c2]">
            正在檢視戰場 — 待選擇：{me?.pendingChoice?.sourceName ?? me?.pendingDeckView?.sourceName ?? me?.pendingNameCard?.sourceName}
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

      {/* Interactive Choice Modal (Guo Jia Blessed Scion / Heaven's Favored, Dungeon Guide, Seiryuu x2, You May, etc.) */}
      {me?.pendingChoice && !peekingBoard && (
        <div
          key={me.pendingChoice.id}
          className="fixed inset-0 z-40 flex items-center justify-center bg-black/80 p-4"
        >
          <div className="w-full max-w-md space-y-4 rounded-2xl border-2 border-[#4fd1c2]/80 bg-[#111b38] p-5 shadow-2xl">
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
            {/第\s*\d+\s*\/\s*\d+\s*次/.test(me.pendingChoice.sourceName + me.pendingChoice.prompt) && (
              <div className="rounded-lg border border-amber-400/70 bg-amber-500/20 px-3 py-1.5 text-xs font-extrabold text-amber-200">
                ⚡ 多重觸發進行中（{me.pendingChoice.sourceName}）— 選完本次後將自動進入下一次觸發！
              </div>
            )}
            <p className="whitespace-pre-wrap text-sm text-slate-100">{me.pendingChoice.prompt}</p>
            <div className="flex flex-col gap-2">
              {me.pendingChoice.options.map((opt) => (
                <button
                  key={opt.id}
                  disabled={choiceLockId === me.pendingChoice!.id}
                  onClick={() => sendAction({ type: 'RESOLVE_CHOICE', optionId: opt.id })}
                  className="rounded-xl border border-[#2f9c8f]/50 bg-[#2f9c8f]/20 px-4 py-2.5 text-sm font-bold text-white transition hover:bg-[#2f9c8f] disabled:opacity-60"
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
                    ? (me.pendingDeckView.minSelect ?? 0) > 0
                      ? `請選擇 ${me.pendingDeckView.minSelect}${
                          me.pendingDeckView.maxSelect && me.pendingDeckView.maxSelect !== me.pendingDeckView.minSelect
                            ? ` ~ ${me.pendingDeckView.maxSelect}`
                            : ''
                        } 張牌`
                      : '點擊卡片進行選擇／取消選擇（可選 0 張跳過）'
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
                    disabled={
                      selectedCardIds.length < (me.pendingDeckView.minSelect ?? 0) &&
                      me.pendingDeckView.cards.length >= (me.pendingDeckView.minSelect ?? 0)
                    }
                    onClick={() => {
                      sendAction({ type: 'RESOLVE_DECK_VIEW', topIds: selectedCardIds, bottomIds: [] });
                      setHoveredCard(null);
                    }}
                    className="rounded-lg bg-[#2f9c8f] px-5 py-2 text-xs font-bold text-white hover:bg-[#38b2a3] disabled:opacity-40"
                  >
                    確認選擇（{selectedCardIds.length}
                    {(me.pendingDeckView.minSelect ?? 0) > 0 ? ` / ${me.pendingDeckView.minSelect}` : ''} 張）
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
                          ? `${
                              c.zone === 'field'
                                ? c.controllerId === playerId
                                  ? '我方場上'
                                  : '對手場上'
                                : c.zone === 'memory'
                                  ? '記憶區'
                                  : c.zone === 'graveyard'
                                    ? '墓地'
                                    : '手牌'
                            } · ${isSelected ? '✓ 已選' : '點擊選擇'}`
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
              {(() => {
                const stackNegateLRs = getAvailableLineageReleases().filter((lr) => lr.isUrgentNegate);
                if (stackNegateLRs.length === 0) return null;
                return (
                  <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border-2 border-amber-400 bg-amber-950/50 p-3">
                    <span className="text-xs font-black text-amber-200">
                      ⚡ 內層血脈可立即反擊此堆疊目標！
                    </span>
                    <div className="flex flex-wrap gap-2">
                      {stackNegateLRs.map((lr) => (
                        <button
                          key={lr.innerCard.instanceId}
                          onClick={() => {
                            sendAction({
                              type: 'ACTIVATE_ABILITY',
                              cardInstanceId: lr.champ.instanceId,
                              lineageCardInstanceId: lr.innerCard.instanceId,
                            });
                            setShowStackModal(false);
                          }}
                          className="rounded-lg bg-amber-400 px-3 py-1.5 text-xs font-black text-slate-950 hover:bg-amber-300"
                        >
                          ⚡ 血脈解放反擊：{lr.innerCard.nameZh || lr.innerCard.name}
                        </button>
                      ))}
                    </div>
                  </div>
                );
              })()}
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

      {/* Declare Card Name Modal (Jianyu, Stifling Gyre, Kingdom's Divide, Crimson Prescience) */}
      {me?.pendingNameCard && !peekingBoard && (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/80 p-4">
          <div className="flex max-h-[90vh] w-full max-w-2xl flex-col gap-3 overflow-hidden rounded-2xl border border-amber-400/60 bg-[#111b38] p-5 shadow-2xl">
            <div className="flex items-center justify-between gap-2 border-b border-slate-800 pb-3">
              <div>
                <h3 className="text-base font-bold text-amber-300">
                  🏷️ {me.pendingNameCard.sourceName} — 宣告牌名
                </h3>
                <p className="mt-0.5 text-xs text-slate-300">{me.pendingNameCard.prompt}</p>
              </div>
              <button
                onClick={() => setPeekingBoard(true)}
                className="inline-flex items-center gap-1 rounded-lg border border-sky-500/40 bg-sky-500/10 px-3 py-1.5 text-xs font-semibold text-sky-300 hover:bg-sky-500/20"
              >
                <Eye className="h-3.5 w-3.5" />
                查看戰場
              </button>
            </div>
            <div className="flex gap-2">
              <input
                type="text"
                value={nameCardQuery}
                onChange={(e) => setNameCardQuery(e.target.value)}
                placeholder="輸入英文或中文牌名搜尋（例如 Arcane Blast、Frostbind...）"
                className="flex-1 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white placeholder-slate-500 focus:border-amber-400 focus:outline-none"
                autoFocus
              />
              <button
                disabled={!nameCardQuery.trim()}
                onClick={() => {
                  if (!nameCardQuery.trim()) return;
                  sendAction({ type: 'RESOLVE_NAME_CARD', cardName: nameCardQuery.trim() });
                }}
                className="rounded-lg bg-amber-500 px-4 py-2 text-xs font-bold text-slate-950 hover:bg-amber-400 disabled:opacity-40"
              >
                直接宣告此名稱
              </button>
            </div>
            <div className="flex-1 overflow-y-auto pr-1">
              {nameCardLoading ? (
                <div className="py-8 text-center text-xs text-slate-400">搜尋卡池中...</div>
              ) : nameCardResults.length === 0 ? (
                <div className="py-8 text-center text-xs text-slate-400">
                  找不到符合的卡牌，可直接輸入完整英文牌名並點擊「直接宣告此名稱」。
                </div>
              ) : (
                <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                  {nameCardResults.map((c) => (
                    <button
                      key={c.slug}
                      onClick={() =>
                        sendAction({ type: 'RESOLVE_NAME_CARD', cardName: c.name })
                      }
                      className="flex flex-col overflow-hidden rounded-xl border border-slate-700 bg-slate-950 p-1.5 text-left transition hover:border-amber-400 hover:bg-amber-950/20"
                    >
                      <div className="aspect-[63/88] w-full overflow-hidden rounded bg-slate-900">
                        {c.imageUrl && (
                          <img src={c.imageUrl} alt={c.name} className="h-full w-full object-contain" />
                        )}
                      </div>
                      <div className="mt-1 truncate text-[11px] font-bold text-slate-100">
                        {c.name}
                      </div>
                      {c.translation?.nameZh && c.translation.nameZh !== c.name && (
                        <div className="truncate text-[10px] text-amber-300">
                          {c.translation.nameZh}
                        </div>
                      )}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Public Reveal Display Banner/Modal (Visible to BOTH Players!) */}
      {gameState.revealedCards && dismissedRevealId !== gameState.revealedCards.id && (
        <div className="fixed inset-x-0 top-16 z-40 flex justify-center px-4">
          <div className="w-full max-w-3xl rounded-2xl border-2 border-amber-400/80 bg-[#0f1934]/95 p-4 shadow-2xl backdrop-blur-md">
            <div className="flex items-start justify-between gap-3 border-b border-slate-800 pb-2">
              <div>
                <h3 className="text-sm font-extrabold text-amber-300">
                  👁️ 公開展示卡牌 — {gameState.revealedCards.sourceName}（{gameState.revealedCards.playerName}）
                </h3>
                <p className="mt-0.5 text-xs text-slate-200">{gameState.revealedCards.noteZh}</p>
              </div>
              <button
                onClick={() => setDismissedRevealId(gameState.revealedCards!.id)}
                className="rounded-lg bg-slate-800 px-3 py-1 text-xs font-bold text-slate-200 hover:bg-slate-700"
              >
                我知道了 (關閉)
              </button>
            </div>
            <div className="mt-3 flex gap-3 overflow-x-auto pb-1">
              {gameState.revealedCards.cards.length === 0 ? (
                <div className="py-4 text-xs text-slate-400">（沒有展示任何卡牌）</div>
              ) : (
                gameState.revealedCards.cards.map((rc) => (
                  <div
                    key={rc.instanceId}
                    onMouseEnter={() => setHoveredCard(rc)}
                    onMouseLeave={() => setHoveredCard(null)}
                    onClick={() => {
                      const cd = instanceToCardData(rc);
                      setInspectedCard(cd);
                      setModalCard(cd);
                    }}
                    className="flex w-28 shrink-0 cursor-pointer flex-col overflow-hidden rounded-xl border border-amber-400/50 bg-slate-950 p-1.5 hover:border-[#4fd1c2]"
                  >
                    <div className="aspect-[63/88] w-full overflow-hidden rounded bg-slate-900">
                      {rc.imageUrl && (
                        <img src={rc.imageUrl} alt={rc.name} className="h-full w-full object-contain" />
                      )}
                    </div>
                    <div className="mt-1 truncate text-[11px] font-bold text-slate-100">
                      {rc.nameZh || rc.name}
                    </div>
                    <div className="text-[10px] font-semibold text-amber-300">
                      {rc.costReserve !== null ? `R:${rc.costReserve}` : rc.costMemory !== null ? `M:${rc.costMemory}` : ''}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* Champion Lineage Viewer Modal (Inspect Lv.0 / Lv.1 / Lv.2 / Lv.3 cards & effects!) */}
      {viewingLineageChamp && (
        <div
          onClick={() => setViewingLineageChamp(null)}
          className="fixed inset-0 z-40 flex items-center justify-center bg-black/80 p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="flex max-h-[88vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-purple-500/60 bg-[#111b38] shadow-2xl"
          >
            <div className="flex items-center justify-between border-b border-slate-800 px-5 py-3">
              <div>
                <h3 className="text-base font-bold text-purple-300">
                  📜 英雄血脈紀錄 (Champion Lineage) — {viewingLineageChamp.nameZh || viewingLineageChamp.name}
                </h3>
                <p className="text-xs text-slate-400">
                  可檢視各等級（Lv.0 ～ Lv.{viewingLineageChamp.level ?? 0}）的英雄卡面、中文說明、繼承效果與血脈解放（Lineage Release）
                </p>
              </div>
              <button
                onClick={() => setViewingLineageChamp(null)}
                className="rounded-lg bg-slate-800 p-1.5 text-slate-300 hover:bg-slate-700"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-4">
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 md:grid-cols-4">
                {(viewingLineageChamp.lineageCards ?? [viewingLineageChamp]).map((lc, idx, arr) => {
                  const isTop = idx === arr.length - 1;
                  const hasLRText = /Lineage Release/i.test(lc.effect ?? '');
                  const hasLR = !isTop && hasLRText;
                  const lrMeta = hasLR ? getLineageReleaseMeta(lc) : null;
                  const canTriggerLR =
                    hasLR &&
                    Boolean(lrMeta?.canTrigger) &&
                    viewingLineageChamp.controllerId === playerId &&
                    isMyPriority;
                  return (
                    <div
                      key={`${lc.instanceId}-${idx}`}
                      className={`flex flex-col overflow-hidden rounded-xl border p-2.5 ${
                        isTop
                          ? 'border-amber-400 bg-amber-950/20'
                          : 'border-slate-700 bg-slate-950'
                      }`}
                    >
                      <div className="mb-1.5 flex items-center justify-between text-[11px] font-bold">
                        <span className="rounded bg-amber-500/90 px-1.5 py-0.5 text-slate-950">
                          Lv.{lc.level ?? idx}
                        </span>
                        <span className="text-slate-400">
                          {isTop ? '目前表層英雄' : '內層血脈'}
                        </span>
                      </div>
                      <div
                        onClick={() => {
                          const cd = instanceToCardData(lc);
                          setInspectedCard(cd);
                          setModalCard(cd);
                        }}
                        className="aspect-[63/88] w-full cursor-pointer overflow-hidden rounded-lg bg-slate-900"
                      >
                        {lc.imageUrl && (
                          <img
                            src={lc.imageUrl}
                            alt={lc.name}
                            className="h-full w-full object-contain hover:scale-105 transition"
                          />
                        )}
                      </div>
                      <div className="mt-2 text-xs font-bold text-slate-100">
                        {lc.nameZh || lc.name}
                      </div>
                      <div className="mt-1 whitespace-pre-wrap text-[11px] leading-relaxed text-slate-300">
                        {lc.effectZh || lc.effect || '（無效果）'}
                      </div>
                      {isTop && hasLRText && (
                        <div className="mt-2 rounded-lg border border-amber-500/40 bg-amber-950/40 p-2 text-[10px] font-semibold text-amber-200">
                          ℹ️ 血脈解放（Lineage Release）須先升級至下一階，使此卡進入「內層血脈」後方可放逐發動。
                        </div>
                      )}
                      {hasLR && !canTriggerLR && lrMeta && viewingLineageChamp.controllerId === playerId && (
                        <div className="mt-2 rounded-lg border border-slate-700 bg-slate-900/90 p-2 text-[10px] text-slate-300">
                          ⏳ {isMyPriority ? lrMeta.reasonZh : '需於你的響應時機 (Opportunity) 發動'}
                        </div>
                      )}
                      {canTriggerLR && (
                        <button
                          onClick={() => {
                            sendAction({
                              type: 'ACTIVATE_ABILITY',
                              cardInstanceId: viewingLineageChamp.instanceId,
                              lineageCardInstanceId: lc.instanceId,
                            });
                            setViewingLineageChamp(null);
                          }}
                          className="mt-2 w-full rounded-lg bg-amber-500 py-1.5 text-xs font-bold text-slate-950 hover:bg-amber-400"
                        >
                          ⚡ 立即發動血脈解放 ({lc.nameZh || lc.name})
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Champion Weapon Attack Picker Modal */}
      {weaponPickerChampId && me && (
        <div
          onClick={() => setWeaponPickerChampId(null)}
          className="fixed inset-0 z-40 flex items-center justify-center bg-black/80 p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-xl space-y-4 rounded-2xl border border-rose-500/50 bg-[#111b38] p-5 shadow-2xl"
          >
            <div className="flex items-center justify-between border-b border-slate-800 pb-2">
              <h3 className="text-base font-bold text-rose-300">
                ⚔️ 英雄攻擊 — 請選擇要揮舞的武器
              </h3>
              <button
                onClick={() => setWeaponPickerChampId(null)}
                className="rounded-lg bg-slate-800 p-1 text-slate-300 hover:bg-slate-700"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
              {me.field
                .filter(
                  (w) =>
                    w.types.includes('WEAPON') &&
                    (w.durability === null || (w.counters?.['durability'] ?? w.durability) > 0)
                )
                .map((w) => {
                  const wPower = (w.power ?? 0) + w.powerMod + (w.counters?.['buff'] ?? 0);
                  const wDur = w.counters?.['durability'] ?? w.durability;
                  return (
                    <button
                      key={w.instanceId}
                      onMouseEnter={() => setHoveredCard(w)}
                      onMouseLeave={() => setHoveredCard(null)}
                      onClick={() => {
                        setSelectedWeaponId(w.instanceId);
                        setAttackingSourceId(weaponPickerChampId);
                        setWeaponPickerChampId(null);
                      }}
                      className="flex flex-col overflow-hidden rounded-xl border border-rose-500/40 bg-slate-950 p-2 text-left transition hover:border-amber-400 hover:bg-rose-950/20"
                    >
                      <div className="aspect-[63/88] w-full overflow-hidden rounded bg-slate-900">
                        {w.imageUrl && (
                          <img src={w.imageUrl} alt={w.name} className="h-full w-full object-contain" />
                        )}
                      </div>
                      <div className="mt-1.5 truncate text-xs font-bold text-slate-100">
                        {w.nameZh || w.name}
                      </div>
                      <div className="mt-0.5 flex items-center justify-between text-[11px] font-bold">
                        <span className="text-rose-300">⚔ +{wPower}</span>
                        {wDur !== null && <span className="text-orange-300">🔨 耐久 {wDur}</span>}
                      </div>
                    </button>
                  );
                })}
            </div>
            <div className="flex justify-end gap-2 border-t border-slate-800 pt-3">
              <button
                onClick={() => {
                  setSelectedWeaponId(null);
                  setAttackingSourceId(weaponPickerChampId);
                  setWeaponPickerChampId(null);
                }}
                className="rounded-lg border border-slate-600 bg-slate-800 px-4 py-1.5 text-xs font-semibold text-slate-200 hover:bg-slate-700"
              >
                不使用武器（徒手攻擊）
              </button>
              <button
                onClick={() => setWeaponPickerChampId(null)}
                className="rounded-lg border border-slate-700 px-4 py-1.5 text-xs text-slate-400 hover:bg-slate-800"
              >
                取消
              </button>
            </div>
          </div>
        </div>
      )}

      <CardModal card={modalCard} onClose={() => setModalCard(null)} />
    </div>
  );
};
