import { useEffect, useState } from 'react';
import { Swords, Layers, Trophy, Ban, BookOpen, Smartphone, Monitor } from 'lucide-react';
import type { DeckList } from './types';
import { Lobby } from './components/Lobby';
import { DeckBuilder } from './components/DeckBuilder';
import { Battlefield } from './components/Battlefield';
import { TopDecksView, BanlistView, KeywordsView } from './components/TcgtwPanels';
import { useDeviceMode } from './hooks/useDeviceMode';

const STORAGE_DECKS_KEY = 'ga_sim_saved_decks';
const STORAGE_PLAYER_ID = 'ga_sim_player_id';
const STORAGE_PLAYER_NAME = 'ga_sim_player_name';

function getOrCreatePlayerId(): string {
  let id = localStorage.getItem(STORAGE_PLAYER_ID);
  if (!id) {
    id = `player-${Math.random().toString(36).slice(2, 10)}`;
    localStorage.setItem(STORAGE_PLAYER_ID, id);
  }
  return id;
}

type NavTab = 'lobby' | 'deck' | 'topdecks' | 'banlist' | 'keywords';

export function App() {
  const { isMobile, setMode } = useDeviceMode();
  const [tab, setTab] = useState<NavTab>('lobby');
  const [activeRoomId, setActiveRoomId] = useState<string | null>(null);
  const [editingDeck, setEditingDeck] = useState<DeckList | null>(null);
  const [playerId] = useState<string>(getOrCreatePlayerId);
  const [playerName, setPlayerName] = useState<string>(
    () => localStorage.getItem(STORAGE_PLAYER_NAME) || '旅人玩家'
  );

  const [starterDecks, setStarterDecks] = useState<DeckList[]>([]);
  const [top8Decks, setTop8Decks] = useState<DeckList[]>([]);
  const [savedDecks, setSavedDecks] = useState<DeckList[]>(() => {
    try {
      const raw = localStorage.getItem(STORAGE_DECKS_KEY);
      return raw ? (JSON.parse(raw) as DeckList[]) : [];
    } catch {
      return [];
    }
  });

  useEffect(() => {
    let cancelled = false;
    const loadDecks = async (attempt = 0) => {
      try {
        const [r1, r2] = await Promise.all([
          fetch('/api/decks/starters'),
          fetch('/api/decks/top8'),
        ]);
        if ((!r1.ok || !r2.ok) && attempt < 5 && !cancelled) {
          setTimeout(() => loadDecks(attempt + 1), 1500);
          return;
        }
        if (r1.ok && !cancelled) setStarterDecks((await r1.json()) as DeckList[]);
        if (r2.ok && !cancelled) setTop8Decks((await r2.json()) as DeckList[]);
      } catch {
        if (attempt < 5 && !cancelled) {
          setTimeout(() => loadDecks(attempt + 1), 1500);
        }
      }
    };
    loadDecks();
    return () => {
      cancelled = true;
    };
  }, []);

  const handlePlayerNameChange = (name: string) => {
    setPlayerName(name);
    localStorage.setItem(STORAGE_PLAYER_NAME, name);
  };

  const handleSaveDeck = (deck: DeckList) => {
    setSavedDecks((prev) => {
      const idx = prev.findIndex((d) => d.id === deck.id);
      const next = idx >= 0 ? prev.map((d) => (d.id === deck.id ? deck : d)) : [...prev, deck];
      localStorage.setItem(STORAGE_DECKS_KEY, JSON.stringify(next));
      return next;
    });
  };

  const handleDeleteDeck = (id: string) => {
    setSavedDecks((prev) => {
      const next = prev.filter((d) => d.id !== id);
      localStorage.setItem(STORAGE_DECKS_KEY, JSON.stringify(next));
      return next;
    });
  };

  const navItems: Array<{ id: NavTab; label: string; icon: typeof Swords }> = [
    { id: 'lobby', label: '對戰廣場', icon: Swords },
    { id: 'deck', label: '卡牌圖鑑 & 組牌', icon: Layers },
    { id: 'topdecks', label: '上位牌組', icon: Trophy },
    { id: 'banlist', label: '禁卡表', icon: Ban },
    { id: 'keywords', label: '關鍵字', icon: BookOpen },
  ];

  return (
    <div className="min-h-screen overflow-x-hidden bg-[#0b1226] text-slate-100">
      {/* tcgtw.com/ga 風格頂部導覽列（自動適配手機 / 電腦版） */}
      <header
        className={`border-b border-[#2f9c8f]/30 bg-[#111b38] ${
          isMobile ? 'flex flex-col gap-2 px-3 py-2.5' : 'flex h-16 items-center justify-between px-6'
        }`}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-[#2f9c8f]/40 bg-[#2f9c8f]/20 text-xs font-extrabold text-[#4fd1c2] sm:h-9 sm:w-9 sm:text-sm">
              GA
            </div>
            <div className="flex items-center gap-2">
              <span className="text-sm font-extrabold tracking-wide text-[#4fd1c2] sm:text-base">
                Grand Archive TCG
              </span>
              {!isMobile && (
                <span className="rounded bg-slate-800 px-2 py-0.5 text-[10px] text-slate-300">
                  繁中圖鑑 · 線上對戰模擬器
                </span>
              )}
            </div>
          </div>

          <button
            onClick={() => setMode(isMobile ? 'desktop' : 'mobile')}
            title="切換手機版 / 電腦版介面"
            className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-slate-700 bg-slate-800/80 px-2 py-1 text-[11px] font-semibold text-slate-200 hover:bg-slate-700"
          >
            {isMobile ? (
              <>
                <Smartphone className="h-3.5 w-3.5 text-[#4fd1c2]" />
                <span>手機版</span>
              </>
            ) : (
              <>
                <Monitor className="h-3.5 w-3.5 text-sky-300" />
                <span>電腦版</span>
              </>
            )}
          </button>
        </div>

        <nav
          className={`flex items-center gap-1.5 ${
            isMobile ? 'overflow-x-auto pb-0.5' : 'flex-wrap'
          }`}
        >
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = !activeRoomId && tab === item.id;
            return (
              <button
                key={item.id}
                onClick={() => {
                  setActiveRoomId(null);
                  setTab(item.id);
                }}
                className={`inline-flex shrink-0 items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-semibold transition sm:px-3 ${
                  active
                    ? 'bg-[#2f9c8f] text-white'
                    : 'text-slate-300 hover:bg-slate-800/80 hover:text-white'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                {item.label}
              </button>
            );
          })}
        </nav>
      </header>

      {/* Main Content */}
      {activeRoomId ? (
        <Battlefield
          roomId={activeRoomId}
          playerId={playerId}
          starterDecks={starterDecks}
          top8Decks={top8Decks}
          savedDecks={savedDecks}
          isMobile={isMobile}
          onLeaveRoom={() => setActiveRoomId(null)}
        />
      ) : tab === 'lobby' ? (
        <Lobby
          playerId={playerId}
          playerName={playerName}
          onChangePlayerName={handlePlayerNameChange}
          onEnterRoom={(rid) => setActiveRoomId(rid)}
        />
      ) : tab === 'deck' ? (
        <DeckBuilder
          savedDecks={savedDecks}
          starterDecks={starterDecks}
          externalDeck={editingDeck}
          onSaveDeck={handleSaveDeck}
          onDeleteDeck={handleDeleteDeck}
        />
      ) : tab === 'topdecks' ? (
        <TopDecksView
          onImportDeck={(deck, openInBuilder) => {
            handleSaveDeck(deck);
            if (openInBuilder) {
              setEditingDeck(deck);
              setTab('deck');
            }
          }}
        />
      ) : tab === 'banlist' ? (
        <BanlistView />
      ) : (
        <KeywordsView />
      )}
    </div>
  );
}

export default App;
