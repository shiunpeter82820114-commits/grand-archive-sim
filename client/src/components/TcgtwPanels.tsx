import React, { useEffect, useState } from 'react';
import { Trophy, Ban, BookOpen, Download, Search, Eye, X, ExternalLink } from 'lucide-react';
import type { CardData, DeckList } from '../types';
import { CardModal } from './CardModal';
import { HoverCardPreview } from './HoverCardPreview';

interface TopDeckEntry {
  rank: number;
  place: string;
  player: string;
  country: string;
  en: string;
  zh: string;
  lead: Array<[number, string]>;
  main: Array<[number, string]>;
}

interface TopEvent {
  id: string;
  t: string;
  d: string;
  fmt: string;
  n: number;
  decks: TopDeckEntry[];
}

interface BanlistCardItem {
  slug: string;
  name: string;
  imageUrl: string;
  note?: string;
}

interface BanlistSection {
  title: string;
  note?: string;
  groups: Array<{
    label: string;
    cls: 'ban' | 'res';
    cards: BanlistCardItem[];
  }>;
}

interface BanlistResponse {
  sections: BanlistSection[];
  note: string;
  link: [string, string];
}

interface KeywordItem {
  name: string;
  group: string;
  kind: string;
  summary: string;
  points?: string[];
  enText?: string;
}

export const TopDecksView: React.FC<{
  onImportDeck: (deck: DeckList, openInBuilder?: boolean) => void;
}> = ({ onImportDeck }) => {
  const [events, setEvents] = useState<TopEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [importedMsg, setImportedMsg] = useState<string | null>(null);

  // Inspecting a Top Deck
  const [inspectingDeck, setInspectingDeck] = useState<{
    event: TopEvent;
    deck: TopDeckEntry;
  } | null>(null);
  const [deckCardsMap, setDeckCardsMap] = useState<Record<string, CardData>>({});
  const [loadingDeckCards, setLoadingDeckCards] = useState(false);
  const [modalCard, setModalCard] = useState<CardData | null>(null);
  const [hoveredCard, setHoveredCard] = useState<CardData | null>(null);

  useEffect(() => {
    fetch('/api/tcgtw/decks')
      .then((r) => r.json())
      .then((d: { events?: TopEvent[] }) => setEvents(d.events ?? []))
      .finally(() => setLoading(false));
  }, []);

  const handleImport = (ev: TopEvent, deck: TopDeckEntry, openInBuilder = false) => {
    const newDeck: DeckList = {
      id: `top-${ev.id}-${deck.rank}-${Date.now()}`,
      name: `[上位] ${deck.zh || deck.en} (${deck.player})`,
      author: deck.player,
      materialDeck: (deck.lead ?? []).map(([count, slug]) => ({ slug, count })),
      mainDeck: (deck.main ?? []).map(([count, slug]) => ({ slug, count })),
    };
    onImportDeck(newDeck, openInBuilder);
    setImportedMsg(`已複製「${newDeck.name}」至你的牌組！`);
    setTimeout(() => setImportedMsg(null), 4000);
  };

  const handleInspectDeck = async (ev: TopEvent, deck: TopDeckEntry) => {
    setInspectingDeck({ event: ev, deck });
    const slugs = Array.from(
      new Set([...(deck.lead ?? []).map(([, s]) => s), ...(deck.main ?? []).map(([, s]) => s)])
    ).filter((s) => !deckCardsMap[s]);

    if (slugs.length > 0) {
      setLoadingDeckCards(true);
      try {
        const res = await fetch('/api/cards/by-slugs', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ slugs }),
        });
        if (res.ok) {
          const map = (await res.json()) as Record<string, CardData>;
          setDeckCardsMap((prev) => ({ ...prev, ...map }));
        }
      } finally {
        setLoadingDeckCards(false);
      }
    }
  };

  if (loading) {
    return <div className="p-8 text-center text-sm text-slate-400">載入上位牌組中...</div>;
  }

  return (
    <div className="mx-auto max-w-6xl space-y-5 p-6">
      <div className="rounded-2xl border border-[#2f9c8f]/35 bg-[#111b38]/90 p-5">
        <h1 className="flex items-center gap-2 text-xl font-bold text-[#4fd1c2]">
          <Trophy className="h-5 w-5" />
          上位牌組 (Top Decks)
        </h1>
        <p className="mt-1 text-xs text-slate-300">
          同步自 tcgtw.com/ga/decks，可點擊「檢視牌表」查看完整卡圖與中文說明，或「複製並編輯」直接加入自己的牌組。
        </p>
      </div>

      {importedMsg && (
        <div className="rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-4 py-2.5 text-sm text-emerald-300">
          {importedMsg}
        </div>
      )}

      <div className="space-y-4">
        {events.slice(0, 12).map((ev) => (
          <div key={ev.id} className="rounded-xl border border-slate-800 bg-[#111b38]/70 p-4">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-2">
              <div>
                <h2 className="text-sm font-bold text-slate-100">{ev.t}</h2>
                <p className="text-xs text-slate-400">
                  {ev.d} · {ev.fmt} · {ev.n} 人參賽
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
              {ev.decks.slice(0, 8).map((d) => (
                <div
                  key={`${ev.id}-${d.rank}-${d.player}`}
                  className="flex items-center justify-between gap-3 rounded-lg border border-slate-800 bg-slate-950/70 p-3"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="rounded bg-[#2f9c8f]/20 px-2 py-0.5 text-[11px] font-bold text-[#4fd1c2]">
                        {d.place || `#${d.rank}`}
                      </span>
                      <span className="truncate text-sm font-bold text-slate-100">
                        {d.zh || d.en}
                      </span>
                    </div>
                    <p className="mt-0.5 truncate text-xs text-slate-400">
                      選手：{d.player} ({d.country}) · 主牌{' '}
                      {(d.main ?? []).reduce((s, [c]) => s + c, 0)} / 物質{' '}
                      {(d.lead ?? []).reduce((s, [c]) => s + c, 0)}
                    </p>
                  </div>
                  <div className="flex shrink-0 flex-col gap-1">
                    <button
                      onClick={() => handleInspectDeck(ev, d)}
                      className="inline-flex items-center justify-center gap-1 rounded-lg border border-sky-500/40 bg-sky-500/15 px-3 py-1 text-xs font-semibold text-sky-300 hover:bg-sky-500/25"
                    >
                      <Eye className="h-3.5 w-3.5" />
                      檢視牌表
                    </button>
                    <button
                      onClick={() => handleImport(ev, d, true)}
                      className="inline-flex items-center justify-center gap-1 rounded-lg bg-[#2f9c8f] px-3 py-1 text-xs font-semibold text-white hover:bg-[#38b2a3]"
                    >
                      <Download className="h-3.5 w-3.5" />
                      複製並編輯
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>

      {/* Top Deck Viewer Modal */}
      {inspectingDeck && (
        <div
          onClick={() => setInspectingDeck(null)}
          className="fixed inset-0 z-40 flex items-center justify-center bg-black/80 p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="flex max-h-[90vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-[#2f9c8f]/40 bg-[#111b38] shadow-2xl"
          >
            <div className="flex items-center justify-between border-b border-slate-800 px-5 py-3.5">
              <div>
                <h3 className="text-base font-bold text-[#4fd1c2]">
                  {inspectingDeck.deck.zh || inspectingDeck.deck.en} — {inspectingDeck.deck.player}
                </h3>
                <p className="text-xs text-slate-400">
                  {inspectingDeck.event.t} ({inspectingDeck.deck.place}) · 點擊任一卡牌可放大檢視與切換高版本卡面
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => {
                    handleImport(inspectingDeck.event, inspectingDeck.deck, true);
                    setInspectingDeck(null);
                  }}
                  className="inline-flex items-center gap-1 rounded-lg bg-[#2f9c8f] px-3 py-1.5 text-xs font-bold text-white hover:bg-[#38b2a3]"
                >
                  <Download className="h-3.5 w-3.5" />
                  複製並編輯此牌組
                </button>
                <button
                  onClick={() => setInspectingDeck(null)}
                  className="rounded-lg bg-slate-800 p-1.5 text-slate-300 hover:bg-slate-700"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            <div className="flex-1 space-y-5 overflow-y-auto p-5">
              {loadingDeckCards && (
                <div className="text-center text-xs text-[#4fd1c2]">正在載入牌表卡圖...</div>
              )}

              <div>
                <h4 className="mb-2 text-xs font-bold text-purple-300">
                  物質牌組 (Material Deck ·{' '}
                  {(inspectingDeck.deck.lead ?? []).reduce((s, [c]) => s + c, 0)} 張)
                </h4>
                <div className="grid grid-cols-3 gap-2.5 sm:grid-cols-6 md:grid-cols-8">
                  {(inspectingDeck.deck.lead ?? []).map(([count, slug]) => {
                    const card = deckCardsMap[slug];
                    return (
                      <div
                        key={`lead-${slug}`}
                        onMouseEnter={() => card && setHoveredCard(card)}
                        onMouseLeave={() => setHoveredCard(null)}
                        onClick={() => card && setModalCard(card)}
                        className="group relative cursor-pointer overflow-hidden rounded-lg border border-slate-700 bg-slate-950 aspect-[63/88] hover:border-[#4fd1c2]"
                      >
                        {card?.imageUrl ? (
                          <img
                            src={card.imageUrl}
                            alt={card.name}
                            className="h-full w-full object-cover"
                          />
                        ) : (
                          <div className="flex h-full items-center justify-center p-1 text-center text-[10px] text-slate-400">
                            {slug}
                          </div>
                        )}
                        <span className="absolute bottom-1 right-1 rounded bg-black/85 px-1.5 py-0.5 text-[10px] font-bold text-white">
                          ×{count}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>

              <div>
                <h4 className="mb-2 text-xs font-bold text-sky-300">
                  主牌組 (Main Deck ·{' '}
                  {(inspectingDeck.deck.main ?? []).reduce((s, [c]) => s + c, 0)} 張)
                </h4>
                <div className="grid grid-cols-3 gap-2.5 sm:grid-cols-6 md:grid-cols-8">
                  {(inspectingDeck.deck.main ?? []).map(([count, slug]) => {
                    const card = deckCardsMap[slug];
                    return (
                      <div
                        key={`main-${slug}`}
                        onMouseEnter={() => card && setHoveredCard(card)}
                        onMouseLeave={() => setHoveredCard(null)}
                        onClick={() => card && setModalCard(card)}
                        className="group relative cursor-pointer overflow-hidden rounded-lg border border-slate-700 bg-slate-950 aspect-[63/88] hover:border-[#4fd1c2]"
                      >
                        {card?.imageUrl ? (
                          <img
                            src={card.imageUrl}
                            alt={card.name}
                            className="h-full w-full object-cover"
                          />
                        ) : (
                          <div className="flex h-full items-center justify-center p-1 text-center text-[10px] text-slate-400">
                            {slug}
                          </div>
                        )}
                        <span className="absolute bottom-1 right-1 rounded bg-black/85 px-1.5 py-0.5 text-[10px] font-bold text-white">
                          ×{count}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      <HoverCardPreview card={!modalCard ? hoveredCard : null} />
      <CardModal card={modalCard} onClose={() => setModalCard(null)} />
    </div>
  );
};

export const BanlistView: React.FC = () => {
  const [data, setData] = useState<BanlistResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [modalCard, setModalCard] = useState<CardData | null>(null);

  useEffect(() => {
    fetch('/api/tcgtw/banlist')
      .then((r) => r.json())
      .then((d: BanlistResponse) => setData(d))
      .finally(() => setLoading(false));
  }, []);

  const openCardModal = async (slug: string) => {
    if (!slug) return;
    const res = await fetch(`/api/cards/${encodeURIComponent(slug)}`);
    if (res.ok) {
      setModalCard((await res.json()) as CardData);
    }
  };

  if (loading) {
    return <div className="p-8 text-center text-sm text-slate-400">載入禁卡表中...</div>;
  }

  return (
    <div className="mx-auto max-w-6xl space-y-6 p-6">
      <div className="rounded-2xl border border-[#2f9c8f]/35 bg-[#111b38]/90 p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h1 className="flex items-center gap-2 text-xl font-bold text-[#4fd1c2]">
            <Ban className="h-5 w-5 text-rose-400" />
            Grand Archive 禁卡表 (Banlist)
          </h1>
          {data?.link && (
            <a
              href={data.link[1]}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 text-xs text-[#4fd1c2] hover:underline"
            >
              {data.link[0]}
              <ExternalLink className="h-3 w-3" />
            </a>
          )}
        </div>
        {data?.note && <p className="mt-2 text-xs leading-relaxed text-slate-300">{data.note}</p>}
      </div>

      {data?.sections.map((sec) => (
        <div
          key={sec.title}
          className="space-y-4 rounded-2xl border border-slate-800 bg-[#111b38]/75 p-5"
        >
          <div>
            <h2 className="text-lg font-bold text-slate-100">{sec.title}</h2>
            {sec.note && <p className="mt-1 text-xs leading-relaxed text-slate-300">{sec.note}</p>}
          </div>

          {sec.groups.map((grp) => (
            <div key={grp.label} className="space-y-2.5">
              <div className="flex items-center gap-2">
                <span
                  className={`rounded-full px-2.5 py-0.5 text-xs font-bold ${
                    grp.cls === 'ban'
                      ? 'bg-rose-500/20 text-rose-300 border border-rose-500/40'
                      : 'bg-amber-500/20 text-amber-300 border border-amber-500/40'
                  }`}
                >
                  {grp.label}（{grp.cards.length}）
                </span>
              </div>

              {grp.cards.length === 0 ? (
                <p className="text-xs text-slate-400">（目前無符合此分類之卡牌）</p>
              ) : (
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 md:grid-cols-6">
                  {grp.cards.map((c) => (
                    <div
                      key={`${grp.label}-${c.name}`}
                      onClick={() => openCardModal(c.slug)}
                      className="group flex cursor-pointer flex-col overflow-hidden rounded-xl border border-slate-800 bg-slate-950/80 transition hover:border-[#4fd1c2]"
                    >
                      <div className="relative w-full overflow-hidden bg-slate-900 aspect-[63/88]">
                        {c.imageUrl ? (
                          <img
                            src={c.imageUrl}
                            alt={c.name}
                            className="h-full w-full object-cover transition group-hover:scale-105"
                            loading="lazy"
                          />
                        ) : (
                          <div className="flex h-full items-center justify-center p-2 text-center text-xs text-slate-400">
                            {c.name}
                          </div>
                        )}
                        {c.note && (
                          <span
                            className={`absolute bottom-1.5 left-1.5 rounded px-1.5 py-0.5 text-[10px] font-bold shadow ${
                              grp.cls === 'ban'
                                ? 'bg-rose-600/90 text-white'
                                : 'bg-emerald-600/90 text-white'
                            }`}
                          >
                            {c.note}
                          </span>
                        )}
                      </div>
                      <div className="p-2 text-center text-xs font-semibold text-slate-200 truncate">
                        {c.name}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>
      ))}

      <CardModal card={modalCard} onClose={() => setModalCard(null)} />
    </div>
  );
};

export const KeywordsView: React.FC = () => {
  const [groups, setGroups] = useState<Array<{ id: string; name: string }>>([]);
  const [keywords, setKeywords] = useState<KeywordItem[]>([]);
  const [q, setQ] = useState('');
  const [activeGroup, setActiveGroup] = useState('ALL');

  useEffect(() => {
    fetch('/api/tcgtw/keywords')
      .then((r) => r.json())
      .then((d: { groups?: Array<{ id: string; name: string }>; keywords?: KeywordItem[] }) => {
        setGroups(d.groups ?? []);
        setKeywords(d.keywords ?? []);
      });
  }, []);

  const filtered = keywords.filter((k) => {
    if (activeGroup !== 'ALL' && k.group !== activeGroup) return false;
    if (q.trim()) {
      const s = q.trim().toLowerCase();
      return (
        k.name.toLowerCase().includes(s) ||
        k.summary.toLowerCase().includes(s) ||
        (k.enText ?? '').toLowerCase().includes(s)
      );
    }
    return true;
  });

  return (
    <div className="mx-auto max-w-6xl space-y-5 p-6">
      <div className="rounded-2xl border border-[#2f9c8f]/35 bg-[#111b38]/90 p-5">
        <h1 className="flex items-center gap-2 text-xl font-bold text-[#4fd1c2]">
          <BookOpen className="h-5 w-5" />
          關鍵字與規則詞彙 (Keywords)
        </h1>
        <p className="mt-1 text-xs text-slate-300">
          同步自 tcgtw.com/ga/keywords，收錄 Grand Archive 核心關鍵字中文說明與官方判例要點。
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <div className="relative flex-1 min-w-[220px]">
          <Search className="absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="搜尋關鍵字 (例如 Taunt, Intercept, Floating Memory)..."
            className="w-full rounded-lg border border-slate-700 bg-slate-950 py-2 pl-9 pr-3 text-sm text-slate-100"
          />
        </div>
        <select
          value={activeGroup}
          onChange={(e) => setActiveGroup(e.target.value)}
          className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-200"
        >
          <option value="ALL">全部分類</option>
          {groups.map((g) => (
            <option key={g.id} value={g.id}>
              {g.name}
            </option>
          ))}
        </select>
      </div>

      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        {filtered.map((kw) => (
          <div
            key={kw.name}
            className="rounded-xl border border-slate-800 bg-[#111b38]/80 p-4 space-y-2"
          >
            <div className="flex items-center justify-between">
              <span className="text-base font-bold text-[#4fd1c2]">{kw.name}</span>
              <span className="rounded bg-slate-800 px-2 py-0.5 text-[11px] text-slate-300">
                {kw.kind}
              </span>
            </div>
            <p className="text-sm text-slate-100">{kw.summary}</p>
            {kw.points && kw.points.length > 0 && (
              <ul className="list-disc pl-4 space-y-1 text-xs text-slate-300">
                {kw.points.map((pt, i) => (
                  <li key={i}>{pt}</li>
                ))}
              </ul>
            )}
            {kw.enText && <p className="text-[11px] italic text-slate-400">{kw.enText}</p>}
          </div>
        ))}
      </div>
    </div>
  );
};
