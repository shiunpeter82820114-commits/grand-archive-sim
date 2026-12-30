import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { DeckList } from '../types.js';
import { cardCatalog } from './cardCatalog.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.resolve(__dirname, '../../data');
const DECKS_CACHE = path.join(DATA_DIR, 'tcgtw-decks.json');
const KEYWORDS_CACHE = path.join(DATA_DIR, 'tcgtw-keywords.json');
const WATCHLIST_CACHE = path.join(DATA_DIR, 'tcgtw-watchlist.json');

interface WatchlistData {
  date?: string;
  next?: string;
  source?: string;
  seasonal?: string[];
  cat1?: string[];
  cat2?: string[];
}

export interface BanlistCardItem {
  slug: string;
  name: string;
  imageUrl: string;
  note?: string;
}

export interface BanlistSection {
  title: string;
  note?: string;
  groups: Array<{
    label: string;
    cls: 'ban' | 'res';
    cards: BanlistCardItem[];
  }>;
}

class TcgtwDataService {
  private decksData: unknown = null;
  private keywordsData: unknown = null;
  private watchlistData: WatchlistData | null = null;

  async getTopDecks(): Promise<unknown> {
    if (this.decksData) return this.decksData;
    try {
      const res = await fetch('https://tcgtw.com/data/ga/decks.json');
      if (res.ok) {
        this.decksData = await res.json();
        fs.writeFileSync(DECKS_CACHE, JSON.stringify(this.decksData), 'utf-8');
        return this.decksData;
      }
    } catch {
      // fallback
    }
    if (fs.existsSync(DECKS_CACHE)) {
      this.decksData = JSON.parse(fs.readFileSync(DECKS_CACHE, 'utf-8'));
      return this.decksData;
    }
    return { updated: '', source: 'tcgtw.com', events: [] };
  }

  async getTop8Decks(): Promise<DeckList[]> {
    const data = (await this.getTopDecks()) as {
      events?: Array<{
        id: string;
        t: string;
        decks?: Array<{
          rank: number;
          place: string;
          player: string;
          en: string;
          zh: string;
          lead?: Array<[number, string]>;
          main?: Array<[number, string]>;
        }>;
      }>;
    };
    const latest = data.events?.[0];
    if (!latest?.decks) return [];
    return latest.decks.slice(0, 8).map((d) => ({
      id: `bot-top-${latest.id}-${d.rank}`,
      name: `[${d.place || `#${d.rank}`}] ${d.zh || d.en} (${d.player})`,
      author: d.player,
      materialDeck: (d.lead ?? []).map(([count, slug]) => ({ slug, count })),
      mainDeck: (d.main ?? []).map(([count, slug]) => ({ slug, count })),
    }));
  }

  async getKeywords(): Promise<unknown> {
    if (this.keywordsData) return this.keywordsData;
    try {
      const res = await fetch('https://tcgtw.com/data/ga/keywords.json');
      if (res.ok) {
        this.keywordsData = await res.json();
        fs.writeFileSync(KEYWORDS_CACHE, JSON.stringify(this.keywordsData), 'utf-8');
        return this.keywordsData;
      }
    } catch {
      // fallback
    }
    if (fs.existsSync(KEYWORDS_CACHE)) {
      this.keywordsData = JSON.parse(fs.readFileSync(KEYWORDS_CACHE, 'utf-8'));
      return this.keywordsData;
    }
    return { intro: '', groups: [], keywords: [] };
  }

  async getWatchlist(): Promise<WatchlistData | null> {
    if (this.watchlistData) return this.watchlistData;
    try {
      const res = await fetch('https://tcgtw.com/data/ga/watchlist.json');
      if (res.ok) {
        this.watchlistData = (await res.json()) as WatchlistData;
        fs.writeFileSync(WATCHLIST_CACHE, JSON.stringify(this.watchlistData), 'utf-8');
        return this.watchlistData;
      }
    } catch {
      // fallback
    }
    if (fs.existsSync(WATCHLIST_CACHE)) {
      this.watchlistData = JSON.parse(fs.readFileSync(WATCHLIST_CACHE, 'utf-8')) as WatchlistData;
      return this.watchlistData;
    }
    return null;
  }

  async getBanlist(): Promise<{
    sections: BanlistSection[];
    note: string;
    link: [string, string];
  }> {
    const w = await this.getWatchlist();
    const allCards = cardCatalog.getAll();

    // Exact tcgtw.com/assets/page/banlist.js logic for GA
    const bannedRaw = allCards.filter(
      (c) =>
        c.legality &&
        Object.keys(c.legality).length === 1 &&
        (c.legality as Record<string, any>).STANDARD?.limit === 0 &&
        !/^(Greater|Lesser) Boon of/.test(c.name)
    );

    const seen = new Set<string>();
    const seasonal = new Set(w?.seasonal ?? []);
    const bannedCards: BanlistCardItem[] = [];
    for (const c of bannedRaw) {
      if (seen.has(c.name)) continue;
      seen.add(c.name);
      bannedCards.push({
        slug: c.slug,
        name: c.name,
        imageUrl: c.imageUrl,
        ...(seasonal.has(c.name) ? { note: '本季禁用' } : {}),
      });
    }

    const byName = new Map<string, (typeof allCards)[number]>();
    for (const c of allCards) {
      if (!byName.has(c.name)) byName.set(c.name, c);
    }

    const mapWatchlistName = (name: string): BanlistCardItem => {
      const card = byName.get(name);
      return card
        ? { slug: card.slug, name: card.name, imageUrl: card.imageUrl, note: '可正常使用' }
        : { slug: '', name, imageUrl: '', note: '可正常使用' };
    };

    const sections: BanlistSection[] = [
      {
        title: '標準（Standard）',
        groups: [
          {
            label: '禁用（Category 3＋本季禁用）',
            cls: 'ban',
            cards: bannedCards,
          },
        ],
      },
    ];

    if (w) {
      sections.push({
        title: '觀察名單（Category 1／2）',
        note: `這些卡只是官方的觀察名單，不是禁卡也不是限制卡，組牌時照一般規定最多放 4 張。Category 2＝重點觀察、之後可能調整，Category 1＝對未來設計空間不健康。公告日 ${w.date ?? ''}${w.next ? `，下次公告 ${w.next}` : ''}。`,
        groups: [
          {
            label: 'Category 2（重點觀察）',
            cls: 'res',
            cards: (w.cat2 ?? []).map(mapWatchlistName),
          },
          {
            label: 'Category 1（觀察）',
            cls: 'res',
            cards: (w.cat1 ?? []).map(mapWatchlistName),
          },
        ],
      });
    }

    return {
      sections,
      note: '禁用卡依官方資料標記為「標準賽制禁用」的卡自動整理；限定產品（例如預組、輪抽專用）的卡本來就不能用於標準賽制，不算禁卡，這裡不列。觀察名單依官方 Ban & Restricted 公告整理。',
      link: ['官方禁卡公告與賽事規則', w?.source || 'https://trg.gatcg.com/card-legality/bans'],
    };
  }
}

export const tcgtwData = new TcgtwDataService();
