import React, { useEffect, useState, useCallback } from 'react';
import {
  Search,
  Plus,
  Minus,
  Save,
  Trash2,
  Download,
  Upload,
  RefreshCw,
  Layers,
  Copy,
  CheckCircle2,
  AlertTriangle,
  ZoomIn,
} from 'lucide-react';
import type { CardData, DeckEntry, DeckList } from '../types';
import { CardInspector } from './CardInspector';
import { CardModal } from './CardModal';
import { HoverCardPreview } from './HoverCardPreview';

interface DeckBuilderProps {
  savedDecks: DeckList[];
  starterDecks: DeckList[];
  externalDeck?: DeckList | null;
  onSaveDeck: (deck: DeckList) => void;
  onDeleteDeck: (id: string) => void;
}

const ELEMENTS = ['ALL', 'NORM', 'FIRE', 'WATER', 'WIND', 'ARCANE', 'ASTRA', 'CRUX', 'EXALTED', 'LUXEM', 'NEOS', 'TERA', 'UMBRA', 'EXIA'];
const CLASSES = ['ALL', 'WARRIOR', 'MAGE', 'ASSASSIN', 'RANGER', 'TAMER', 'CLERIC', 'GUARDIAN'];
const TYPES: Array<{ value: string; label: string }> = [
  { value: 'ALL', label: '類別: 全部' },
  { value: 'CHAMPION', label: '勇者 (CHAMPION)' },
  { value: 'REGALIA', label: '王權 (REGALIA)' },
  { value: 'ALLY', label: '盟友 (ALLY)' },
  { value: 'ACTION', label: '行動 (ACTION)' },
  { value: 'ATTACK', label: '攻擊 (ATTACK)' },
  { value: 'ITEM', label: '物品 (ITEM)' },
  { value: 'WEAPON', label: '武器 (WEAPON)' },
  { value: 'PHANTASIA', label: '幻象 (PHANTASIA)' },
  { value: 'DOMAIN', label: '領域 (DOMAIN)' },
  { value: 'MASTERY', label: '精通 (MASTERY)' },
  { value: 'TOKEN', label: '衍生物 (TOKEN)' },
];

export const DeckBuilder: React.FC<DeckBuilderProps> = ({
  savedDecks,
  starterDecks,
  externalDeck,
  onSaveDeck,
  onDeleteDeck,
}) => {
  const [q, setQ] = useState('');
  const [element, setElement] = useState('ALL');
  const [cardClass, setCardClass] = useState('ALL');
  const [type, setType] = useState('ALL');
  const [speed, setSpeed] = useState('ALL');
  const [costMax, setCostMax] = useState('');
  const [scriptedOnly, setScriptedOnly] = useState(false);
  const [page, setPage] = useState(1);

  const [cards, setCards] = useState<CardData[]>([]);
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [loading, setLoading] = useState(false);
  const [syncing, setSyncing] = useState(false);

  const [selectedCard, setSelectedCard] = useState<CardData | null>(null);
  const [modalCard, setModalCard] = useState<CardData | null>(null);
  const [hoveredCard, setHoveredCard] = useState<CardData | null>(null);
  const [cardCache, setCardCache] = useState<Record<string, CardData>>({});
  const [bannedNames, setBannedNames] = useState<Set<string>>(new Set());

  useEffect(() => {
    fetch('/api/tcgtw/banlist')
      .then((r) => r.json())
      .then((d: { sections?: Array<{ groups: Array<{ cls: string; cards: Array<{ name: string }> }> }> }) => {
        const set = new Set<string>();
        for (const sec of d.sections ?? []) {
          for (const g of sec.groups) {
            if (g.cls === 'ban') {
              for (const c of g.cards) set.add(c.name);
            }
          }
        }
        setBannedNames(set);
      })
      .catch(() => {});
  }, []);

  // Current Deck State
  const [deckId, setDeckId] = useState(() => `deck-${Date.now()}`);
  const [deckName, setDeckName] = useState('我的新牌組');
  const [mainDeck, setMainDeck] = useState<DeckEntry[]>([]);
  const [materialDeck, setMaterialDeck] = useState<DeckEntry[]>([]);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const fetchCards = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams({
        page: String(page),
        limit: '24',
      });
      if (q.trim()) params.set('q', q.trim());
      if (element !== 'ALL') params.set('element', element);
      if (cardClass !== 'ALL') params.set('class', cardClass);
      if (type !== 'ALL') params.set('type', type);
      if (speed !== 'ALL') params.set('speed', speed);
      if (costMax !== '') params.set('costMax', costMax);
      if (scriptedOnly) params.set('scriptedOnly', 'true');

      const res = await fetch(`/api/cards?${params.toString()}`);
      const data = (await res.json()) as {
        items: CardData[];
        total: number;
        totalPages: number;
      };
      setCards(data.items);
      setTotal(data.total);
      setTotalPages(data.totalPages);
      setCardCache((prev) => {
        const next = { ...prev };
        for (const c of data.items) next[c.slug] = c;
        return next;
      });
    } finally {
      setLoading(false);
    }
  }, [page, q, element, cardClass, type, speed, costMax, scriptedOnly]);

  useEffect(() => {
    const timer = setTimeout(() => {
      fetchCards();
    }, 200);
    return () => clearTimeout(timer);
  }, [fetchCards]);

  const handleSyncApi = async () => {
    setSyncing(true);
    try {
      const res = await fetch('/api/cards/sync', { method: 'POST' });
      const data = (await res.json()) as { count: number };
      setStatusMsg(`已同步共 ${data.count} 張卡牌與繁中圖鑑翻譯！`);
      fetchCards();
    } finally {
      setSyncing(false);
    }
  };

  const isMaterialCard = (card: CardData) =>
    card.types.includes('CHAMPION') || card.types.includes('REGALIA');

  const isDivineRelic = (card?: CardData) =>
    Boolean(card && /\bDivine Relic\b/i.test((card.effectRaw ?? card.effect ?? '').replace(/\*\*/g, '').replace(/\([^)]*\)/g, ' ')));

  const addToDeck = (card: CardData, target?: 'main' | 'material') => {
    if (bannedNames.has(card.name)) {
      setStatusMsg(`「${card.name}」為標準賽制禁卡，不准加入套牌！`);
      return;
    }
    const dest = target ?? (isMaterialCard(card) ? 'material' : 'main');
    if (dest === 'material') {
      const totalMat = materialDeck.reduce((s, e) => s + e.count, 0);
      if (totalMat >= 12) {
        setStatusMsg('物質牌組 (Material Deck) 上限為 12 張！');
        return;
      }
      if (isDivineRelic(card)) {
        const existingDR = materialDeck.find((e) => e.slug !== card.slug && isDivineRelic(cardCache[e.slug]));
        if (existingDR) {
          setStatusMsg(
            `依官方規則，物質牌組只能放 1 張「Divine Relic」（目前已有 ${cardCache[existingDR.slug]?.name ?? existingDR.slug}）！`
          );
          return;
        }
      }
      setMaterialDeck((prev) => {
        const existing = prev.find((e) => e.slug === card.slug);
        if (existing) return prev; // Material Deck max 1 copy per card
        return [...prev, { slug: card.slug, count: 1 }];
      });
    } else {
      setMainDeck((prev) => {
        const existing = prev.find((e) => e.slug === card.slug);
        if (existing) {
          if (existing.count >= 4) {
            setStatusMsg('主牌組同名卡上限為 4 張！');
            return prev;
          }
          return prev.map((e) => (e.slug === card.slug ? { ...e, count: e.count + 1 } : e));
        }
        return [...prev, { slug: card.slug, count: 1 }];
      });
    }
  };

  const updateCount = (dest: 'main' | 'material', slug: string, delta: number) => {
    const setter = dest === 'main' ? setMainDeck : setMaterialDeck;
    setter((prev) =>
      prev
        .map((e) => (e.slug === slug ? { ...e, count: e.count + delta } : e))
        .filter((e) => e.count > 0)
    );
  };

  const loadDeck = async (deck: DeckList) => {
    setDeckId(deck.isStarter ? `deck-${Date.now()}` : deck.id);
    setDeckName(deck.isStarter ? `${deck.name} (複本)` : deck.name);
    setMainDeck(deck.mainDeck);
    setMaterialDeck(deck.materialDeck);

    // Ensure card metadata is cached for display
    const missingSlugs = [...deck.mainDeck, ...deck.materialDeck]
      .map((e) => e.slug)
      .filter((s) => !cardCache[s]);
    if (missingSlugs.length > 0) {
      const fetched: Record<string, CardData> = {};
      await Promise.all(
        missingSlugs.map(async (s) => {
          const r = await fetch(`/api/cards/${encodeURIComponent(s)}`);
          if (r.ok) {
            const c = (await r.json()) as CardData;
            fetched[s] = c;
          }
        })
      );
      setCardCache((prev) => ({ ...prev, ...fetched }));
    }
  };

  const handleSave = () => {
    const deck: DeckList = {
      id: deckId,
      name: deckName.trim() || '未命名牌組',
      mainDeck,
      materialDeck,
    };
    onSaveDeck(deck);
    setStatusMsg(`已儲存牌組「${deck.name}」！`);
  };

  const handleDuplicateDeck = () => {
    const newId = `deck-${Date.now()}`;
    const copyName = `${deckName.trim() || '未命名牌組'} (複製)`;
    const copied: DeckList = {
      id: newId,
      name: copyName,
      mainDeck: mainDeck.map((e) => ({ ...e })),
      materialDeck: materialDeck.map((e) => ({ ...e })),
    };
    setDeckId(newId);
    setDeckName(copyName);
    onSaveDeck(copied);
    setStatusMsg(`已複製並建立新套牌「${copyName}」！`);
  };

  useEffect(() => {
    if (externalDeck) {
      loadDeck(externalDeck);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [externalDeck]);

  const handleExport = () => {
    const deck: DeckList = { id: deckId, name: deckName, mainDeck, materialDeck };
    const blob = new Blob([JSON.stringify(deck, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${deckName || 'deck'}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleImport = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result)) as DeckList;
        loadDeck({
          id: `deck-${Date.now()}`,
          name: parsed.name || '匯入牌組',
          mainDeck: parsed.mainDeck || [],
          materialDeck: parsed.materialDeck || [],
        });
        setStatusMsg('匯入牌組成功！');
      } catch {
        setStatusMsg('匯入失敗：JSON 格式錯誤。');
      }
    };
    reader.readAsText(file);
  };

  const mainCount = mainDeck.reduce((s, e) => s + e.count, 0);
  const matCount = materialDeck.reduce((s, e) => s + e.count, 0);

  // Official Grand Archive Deck Rules Validation
  const hasLv0Champ = materialDeck.some((e) => {
    const c = cardCache[e.slug];
    return c ? c.types.includes('CHAMPION') && c.level === 0 : e.slug.includes('spirit-of-');
  });
  const hasBannedCard = [...mainDeck, ...materialDeck].some((e) => {
    const c = cardCache[e.slug];
    return c ? bannedNames.has(c.name) : false;
  });
  const divineRelicCount = materialDeck.filter((e) => isDivineRelic(cardCache[e.slug])).length;
  const isDivineRelicValid = divineRelicCount <= 1;
  const isMainValid = mainCount >= 60;
  const isMatValid = matCount >= 1 && matCount <= 12 && hasLv0Champ && isDivineRelicValid;
  const isDeckLegal = isMainValid && isMatValid && !hasBannedCard;

  return (
    <div className="grid h-[calc(100vh-64px)] grid-cols-1 gap-3 p-3 lg:grid-cols-12">
      {/* Left: Search & Card Pool (5 cols) */}
      <div className="flex flex-col gap-3 overflow-hidden rounded-xl border border-slate-800 bg-slate-900/60 p-3 lg:col-span-5">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative flex-1 min-w-[200px]">
            <Search className="absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
            <input
              value={q}
              onChange={(e) => {
                setQ(e.target.value);
                setPage(1);
              }}
              placeholder="搜尋卡名、中文譯名、效果關鍵字..."
              className="w-full rounded-lg border border-slate-700 bg-slate-950 py-2 pl-9 pr-3 text-sm text-slate-100 placeholder:text-slate-500 focus:border-amber-500 focus:outline-none"
            />
          </div>
          <button
            onClick={handleSyncApi}
            disabled={syncing}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-xs font-medium text-slate-200 hover:bg-slate-700 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${syncing ? 'animate-spin' : ''}`} />
            {syncing ? '同步中...' : '同步官方卡池'}
          </button>
        </div>

        {/* Filters */}
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
          <select
            value={element}
            onChange={(e) => {
              setElement(e.target.value);
              setPage(1);
            }}
            className="rounded-lg border border-slate-700 bg-slate-950 px-2 py-1.5 text-xs text-slate-200"
          >
            {ELEMENTS.map((el) => (
              <option key={el} value={el}>
                元素: {el}
              </option>
            ))}
          </select>
          <select
            value={cardClass}
            onChange={(e) => {
              setCardClass(e.target.value);
              setPage(1);
            }}
            className="rounded-lg border border-slate-700 bg-slate-950 px-2 py-1.5 text-xs text-slate-200"
          >
            {CLASSES.map((c) => (
              <option key={c} value={c}>
                職業: {c}
              </option>
            ))}
          </select>
          <select
            value={type}
            onChange={(e) => {
              setType(e.target.value);
              setPage(1);
            }}
            className="rounded-lg border border-slate-700 bg-slate-950 px-2 py-1.5 text-xs text-slate-200"
          >
            {TYPES.map((t) => (
              <option key={t.value} value={t.value}>
                {t.label}
              </option>
            ))}
          </select>
          <select
            value={speed}
            onChange={(e) => {
              setSpeed(e.target.value);
              setPage(1);
            }}
            className="rounded-lg border border-slate-700 bg-slate-950 px-2 py-1.5 text-xs text-slate-200"
          >
            <option value="ALL">速度: 全部</option>
            <option value="FAST">Fast (快速)</option>
            <option value="SLOW">Slow (慢速)</option>
          </select>
          <input
            type="number"
            min={0}
            max={20}
            value={costMax}
            onChange={(e) => {
              setCostMax(e.target.value);
              setPage(1);
            }}
            placeholder="最大費用"
            className="rounded-lg border border-slate-700 bg-slate-950 px-2 py-1.5 text-xs text-slate-200"
          />
        </div>

        <div className="flex items-center justify-between text-xs text-slate-400">
          <label className="flex items-center gap-1.5 cursor-pointer">
            <input
              type="checkbox"
              checked={scriptedOnly}
              onChange={(e) => {
                setScriptedOnly(e.target.checked);
                setPage(1);
              }}
              className="rounded border-slate-700 bg-slate-950 text-amber-500"
            />
            僅顯示支援自動效果結算卡牌
          </label>
          <span>共 {total} 張符合條件</span>
        </div>

        {/* Card Grid */}
        <div className="grid flex-1 grid-cols-2 gap-2.5 overflow-y-auto pr-1 sm:grid-cols-3 md:grid-cols-4">
          {loading ? (
            <div className="col-span-full py-12 text-center text-sm text-slate-400">載入卡牌中...</div>
          ) : (
            cards.map((card) => {
              const isBanned = bannedNames.has(card.name);
              return (
              <div
                key={card.slug}
                onMouseEnter={() => setHoveredCard(card)}
                onMouseLeave={() => setHoveredCard(null)}
                onClick={() => setSelectedCard(card)}
                className={`group relative cursor-pointer overflow-hidden rounded-xl border transition ${
                  selectedCard?.slug === card.slug
                    ? 'border-[#4fd1c2] ring-2 ring-[#4fd1c2]/50'
                    : isBanned
                      ? 'border-rose-500/70 bg-rose-950/20'
                      : 'border-slate-800 bg-slate-950 hover:border-slate-500'
                }`}
              >
                <div className="relative aspect-[63/88] w-full overflow-hidden bg-slate-950">
                  {card.imageUrl ? (
                    <img
                      src={card.imageUrl}
                      alt={card.name}
                      className={`h-full w-full object-contain transition duration-200 group-hover:scale-[1.03] ${isBanned ? 'opacity-65 grayscale-[30%]' : ''}`}
                      loading="lazy"
                    />
                  ) : (
                    <div className="flex h-full items-center justify-center p-2 text-center text-xs text-slate-500">
                      {card.name}
                    </div>
                  )}
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      setModalCard(card);
                    }}
                    title="放大檢視與切換高版本"
                    className="absolute right-1.5 top-1.5 rounded-full bg-black/75 p-1.5 text-white opacity-0 transition group-hover:opacity-100 hover:bg-black"
                  >
                    <ZoomIn className="h-3.5 w-3.5" />
                  </button>
                  {isBanned ? (
                    <span className="absolute left-1.5 top-1.5 rounded bg-rose-600 px-1.5 py-0.5 text-[10px] font-bold text-white shadow">
                      禁卡
                    </span>
                  ) : (
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        addToDeck(card);
                      }}
                      title="加入牌組"
                      className="absolute bottom-1.5 right-1.5 rounded-full bg-[#2f9c8f] p-1.5 text-white shadow-md opacity-90 hover:bg-[#38b2a3] hover:opacity-100"
                    >
                      <Plus className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              </div>
              );
            })
          )}
        </div>

        {/* Pagination */}
        <div className="flex items-center justify-between border-t border-slate-800 pt-2 text-xs">
          <button
            disabled={page <= 1}
            onClick={() => setPage((p) => p - 1)}
            className="rounded border border-slate-700 px-2.5 py-1 text-slate-300 hover:bg-slate-800 disabled:opacity-40"
          >
            上一頁
          </button>
          <span className="text-slate-400">
            第 {page} / {totalPages} 頁
          </span>
          <button
            disabled={page >= totalPages}
            onClick={() => setPage((p) => p + 1)}
            className="rounded border border-slate-700 px-2.5 py-1 text-slate-300 hover:bg-slate-800 disabled:opacity-40"
          >
            下一頁
          </button>
        </div>
      </div>

      {/* Middle: Card Inspector (4 cols - enlarged preview) */}
      <div className="overflow-hidden lg:col-span-4">
        <CardInspector card={selectedCard} />
      </div>

      {/* Right: Deck Editor (3 cols) */}
      <div className="flex flex-col gap-2.5 overflow-hidden rounded-xl border border-slate-800 bg-slate-900/70 p-3 lg:col-span-3">
        <div className="flex items-center justify-between">
          <span className="flex items-center gap-1.5 text-sm font-bold text-amber-300">
            <Layers className="h-4 w-4" />
            牌組編輯器
          </span>
          <div className="flex gap-1">
            <button
              onClick={handleExport}
              title="匯出 JSON"
              className="rounded border border-slate-700 p-1.5 text-slate-300 hover:bg-slate-800"
            >
              <Download className="h-3.5 w-3.5" />
            </button>
            <label
              title="匯入 JSON"
              className="cursor-pointer rounded border border-slate-700 p-1.5 text-slate-300 hover:bg-slate-800"
            >
              <Upload className="h-3.5 w-3.5" />
              <input type="file" accept=".json" onChange={handleImport} className="hidden" />
            </label>
          </div>
        </div>

        {/* Saved / Starter selector */}
        <select
          onChange={(e) => {
            const val = e.target.value;
            if (!val) return;
            const found = [...starterDecks, ...savedDecks].find((d) => d.id === val);
            if (found) loadDeck(found);
          }}
          defaultValue=""
          className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-200"
        >
          <option value="" disabled>
            載入預組或已儲存牌組...
          </option>
          <optgroup label="官方預組 (Starter Decks)">
            {starterDecks.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
              </option>
            ))}
          </optgroup>
          {savedDecks.length > 0 && (
            <optgroup label="我的自訂牌組">
              {savedDecks.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </optgroup>
          )}
        </select>

        <div className="flex gap-2">
          <input
            value={deckName}
            onChange={(e) => setDeckName(e.target.value)}
            placeholder="牌組名稱"
            className="flex-1 rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100"
          />
          <button
            onClick={handleSave}
            className="inline-flex items-center gap-1 rounded-lg bg-[#2f9c8f] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#38b2a3]"
          >
            <Save className="h-3.5 w-3.5" />
            儲存
          </button>
          <button
            onClick={handleDuplicateDeck}
            title="複製目前套牌為新套牌"
            className="inline-flex items-center gap-1 rounded-lg border border-sky-500/40 bg-sky-500/15 px-2.5 py-1.5 text-xs font-semibold text-sky-300 hover:bg-sky-500/25"
          >
            <Copy className="h-3.5 w-3.5" />
            複製
          </button>
          {savedDecks.some((d) => d.id === deckId) && (
            <button
              onClick={() => onDeleteDeck(deckId)}
              title="刪除此牌組"
              className="rounded-lg border border-rose-500/40 bg-rose-500/10 p-1.5 text-rose-300 hover:bg-rose-500/20"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        {/* GA Official Deck Size & Rule Check */}
        <div
          className={`rounded-lg border p-2 text-[11px] space-y-1 ${
            isDeckLegal
              ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-300'
              : 'border-amber-500/35 bg-amber-500/10 text-amber-200'
          }`}
        >
          <div className="flex items-center justify-between font-bold">
            <span className="flex items-center gap-1">
              {isDeckLegal ? (
                <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
              ) : (
                <AlertTriangle className="h-3.5 w-3.5 text-amber-400" />
              )}
              GA 官方牌組張數檢查
            </span>
            <span>{isDeckLegal ? '符合官方賽制' : '尚未符合標準'}</span>
          </div>
          <div className="flex flex-wrap justify-between gap-1 text-[10px]">
            <span className={isMainValid ? 'text-emerald-300' : 'text-amber-300'}>
              • 主牌組 (Main): {mainCount} / 60+ 張（同名上限 4）
            </span>
            <span className={isMatValid ? 'text-emerald-300' : 'text-amber-300'}>
              • 物質牌組 (Material): {matCount} / 12 張（需含 Lv.0 勇者、Divine Relic ≤ 1）
            </span>
            {!isDivineRelicValid && (
              <span className="text-rose-300 font-bold">
                • 違規：Divine Relic 超過 1 張（目前 {divineRelicCount} 張）
              </span>
            )}
            {hasBannedCard && (
              <span className="text-rose-300 font-bold">
                • 違規：套牌內含標準賽制禁卡
              </span>
            )}
          </div>
        </div>

        {statusMsg && (
          <div className="rounded bg-amber-500/15 px-2.5 py-1 text-[11px] text-amber-300">
            {statusMsg}
          </div>
        )}

        <div className="flex-1 space-y-3 overflow-y-auto pr-1">
          {/* Material Deck */}
          <div>
            <div className="mb-1 flex items-center justify-between text-xs font-semibold text-purple-300">
              <span>物質牌組 (Material Deck)</span>
              <span>{matCount} / 12</span>
            </div>
            <div className="space-y-1">
              {materialDeck.map((entry) => {
                const c = cardCache[entry.slug];
                const isBanned = c ? bannedNames.has(c.name) : false;
                return (
                  <div
                    key={entry.slug}
                    onClick={() => c && setSelectedCard(c)}
                    className={`flex cursor-pointer items-center justify-between rounded border px-2 py-1 text-xs ${
                      isBanned
                        ? 'border-rose-500/60 bg-rose-950/30'
                        : 'border-slate-800 bg-slate-950/70 hover:border-slate-700'
                    }`}
                  >
                    <span className="flex items-center gap-1.5 truncate text-slate-200">
                      {isBanned && (
                        <span className="rounded bg-rose-600 px-1 py-0.5 text-[9px] font-bold text-white">
                          禁卡
                        </span>
                      )}
                      {c?.name ?? entry.slug}
                    </span>
                    <div className="flex items-center gap-1">
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          updateCount('material', entry.slug, -1);
                        }}
                        className="rounded bg-slate-800 p-0.5 text-slate-300 hover:bg-slate-700"
                      >
                        <Minus className="h-3 w-3" />
                      </button>
                      <span className="w-4 text-center">{entry.count}</span>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Main Deck */}
          <div>
            <div className="mb-1 flex items-center justify-between text-xs font-semibold text-sky-300">
              <span>主牌組 (Main Deck)</span>
              <span className={mainCount >= 60 ? 'text-emerald-400' : 'text-amber-400'}>
                {mainCount} 張 (建議 ≥ 60)
              </span>
            </div>
            <div className="space-y-1">
              {mainDeck.map((entry) => {
                const c = cardCache[entry.slug];
                const isBanned = c ? bannedNames.has(c.name) : false;
                return (
                  <div
                    key={entry.slug}
                    onClick={() => c && setSelectedCard(c)}
                    className={`flex cursor-pointer items-center justify-between rounded border px-2 py-1 text-xs ${
                      isBanned
                        ? 'border-rose-500/60 bg-rose-950/30'
                        : 'border-slate-800 bg-slate-950/70 hover:border-slate-700'
                    }`}
                  >
                    <span className="flex items-center gap-1.5 truncate text-slate-200">
                      {isBanned && (
                        <span className="rounded bg-rose-600 px-1 py-0.5 text-[9px] font-bold text-white">
                          禁卡
                        </span>
                      )}
                      {c?.name ?? entry.slug}
                    </span>
                    <div className="flex items-center gap-1">
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          updateCount('main', entry.slug, -1);
                        }}
                        className="rounded bg-slate-800 p-0.5 text-slate-300 hover:bg-slate-700"
                      >
                        <Minus className="h-3 w-3" />
                      </button>
                      <span className="w-4 text-center">{entry.count}</span>
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          if (entry.count < 4) updateCount('main', entry.slug, 1);
                        }}
                        className="rounded bg-slate-800 p-0.5 text-slate-300 hover:bg-slate-700"
                      >
                        <Plus className="h-3 w-3" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </div>
      <HoverCardPreview card={!modalCard ? hoveredCard : null} />
      <CardModal card={modalCard} onClose={() => setModalCard(null)} />
    </div>
  );
};
