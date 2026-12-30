import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { CardData, CardEdition } from '../types.js';
import { isCardScripted } from '../engine/effectRegistry.js';
import { translator } from './translator.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.resolve(__dirname, '../../data');
const CACHE_FILE = path.join(DATA_DIR, 'cards-cache.json');
const GATCG_API_BASE = 'https://api.gatcg.com';
const TCGTW_CARDS_URL = 'https://tcgtw.com/data/ga/cards.json';

interface TcgtwRawCard {
  id: string;
  slug: string;
  name: string;
  types?: string[];
  sub?: string[];
  classes?: string[];
  el?: string[];
  cost?: { t?: string; v?: string | number } | null;
  power?: number | null;
  life?: number | null;
  level?: number | null;
  durability?: number | null;
  speed?: boolean | null;
  effect?: string | null;
  flavor?: string | null;
  img?: string;
  set?: string;
  rarity?: string | number;
  legal?: Record<string, any> | null;
}

interface RawGatchCard {
  uuid: string;
  slug: string;
  name: string;
  types?: string[];
  subtypes?: string[];
  classes?: string[];
  elements?: string[];
  element?: string;
  cost_memory?: number | null;
  cost_reserve?: number | null;
  power?: number | null;
  life?: number | null;
  level?: number | null;
  durability?: number | null;
  speed?: boolean | null;
  effect?: string | null;
  effect_raw?: string | null;
  flavor?: string | null;
  legality?: Record<string, any> | null;
  editions?: Array<{
    uuid?: string;
    slug?: string;
    image?: string;
    rarity?: number;
    is_default?: boolean;
    collector_number?: string;
    set?: { prefix?: string; name?: string };
  }>;
  result_editions?: Array<{
    uuid?: string;
    slug?: string;
    image?: string;
    rarity?: number;
    is_default?: boolean;
    collector_number?: string;
    set?: { prefix?: string; name?: string };
  }>;
}

function mapTcgtwCard(raw: TcgtwRawCard): CardData {
  const costVal = raw.cost?.v !== undefined && raw.cost?.v !== null ? Number(raw.cost.v) : null;
  const costMemory = raw.cost?.t === 'memory' && !Number.isNaN(costVal) ? costVal : null;
  const costReserve = raw.cost?.t === 'reserve' && !Number.isNaN(costVal) ? costVal : null;

  return {
    uuid: raw.id,
    slug: raw.slug,
    name: raw.name,
    types: raw.types ?? [],
    subtypes: raw.sub ?? [],
    classes: raw.classes ?? [],
    elements: raw.el ?? [],
    costMemory,
    costReserve,
    power: raw.power ?? null,
    life: raw.life ?? null,
    level: raw.level ?? null,
    durability: raw.durability ?? null,
    speed: Boolean(raw.speed),
    effect: raw.effect ?? null,
    effectRaw: raw.effect ?? null,
    flavor: raw.flavor ?? null,
    imageUrl: raw.img ?? '',
    setPrefix: raw.set ?? '',
    rarity: typeof raw.rarity === 'number' ? raw.rarity : 0,
    editions: [],
    legality: raw.legal ?? null,
    scripted: isCardScripted(raw.slug, raw.effect ?? ''),
  };
}

function mapRawGatchCard(raw: RawGatchCard): CardData {
  const rawEds = (raw.result_editions && raw.result_editions.length > 0 ? raw.result_editions : raw.editions) ?? [];
  const editions: CardEdition[] = rawEds
    .map((ed) => {
      const imgPath = ed.image ?? '';
      const imageUrl = imgPath.startsWith('http')
        ? imgPath
        : imgPath
          ? `${GATCG_API_BASE}${imgPath}`
          : '';
      return {
        uuid: ed.uuid ?? raw.uuid,
        slug: ed.slug ?? raw.slug,
        imageUrl,
        setPrefix: ed.set?.prefix ?? '',
        setName: ed.set?.name ?? '',
        collectorNumber: ed.collector_number ?? '',
        rarity: ed.rarity ?? 0,
        isDefault: Boolean(ed.is_default),
      };
    })
    .filter((ed) => Boolean(ed.imageUrl));

  const sortedForNormal = [...editions].sort((a, b) => {
    if (a.isDefault !== b.isDefault) return a.isDefault ? -1 : 1;
    return a.rarity - b.rarity;
  });
  const normalEd = sortedForNormal[0];

  return {
    uuid: raw.uuid,
    slug: raw.slug,
    name: raw.name,
    types: raw.types ?? [],
    subtypes: raw.subtypes ?? [],
    classes: raw.classes ?? [],
    elements: raw.elements ?? (raw.element ? [raw.element] : []),
    costMemory: raw.cost_memory ?? null,
    costReserve: raw.cost_reserve ?? null,
    power: raw.power ?? null,
    life: raw.life ?? null,
    level: raw.level ?? null,
    durability: raw.durability ?? null,
    speed: Boolean(raw.speed),
    effect: raw.effect ?? null,
    effectRaw: raw.effect_raw ?? null,
    flavor: raw.flavor ?? null,
    imageUrl: normalEd?.imageUrl ?? '',
    setPrefix: normalEd?.setPrefix ?? '',
    rarity: normalEd?.rarity ?? 0,
    editions,
    legality: raw.legality ?? null,
    scripted: isCardScripted(raw.slug, raw.effect_raw ?? raw.effect ?? ''),
  };
}

class CardCatalogService {
  private cardsBySlug = new Map<string, CardData>();
  private loadingPromise: Promise<void> | null = null;
  private initialized = false;

  async init(): Promise<void> {
    if (this.initialized) return;
    if (this.loadingPromise) return this.loadingPromise;

    this.loadingPromise = this._load();
    await this.loadingPromise;
    this.initialized = true;
  }

  private async _load(): Promise<void> {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }

    if (fs.existsSync(CACHE_FILE)) {
      try {
        const rawJson = fs.readFileSync(CACHE_FILE, 'utf-8');
        const parsed: CardData[] = JSON.parse(rawJson);
        if (parsed.length >= 2500) {
          for (const card of parsed) {
            card.scripted = isCardScripted(card.slug, card.effectRaw ?? card.effect ?? '');
            this.cardsBySlug.set(card.slug, card);
          }
          console.log(`[CardCatalog] Loaded ${this.cardsBySlug.size} cards from local cache.`);
          return;
        }
      } catch (err) {
        console.warn('[CardCatalog] Failed to read cache, syncing from tcgtw.com:', err);
      }
    }

    await this.syncFromApi();
  }

  async syncFromApi(): Promise<number> {
    console.log(`[CardCatalog] Syncing full catalog from ${TCGTW_CARDS_URL}...`);
    try {
      const res = await fetch(TCGTW_CARDS_URL);
      if (res.ok) {
        const json = (await res.json()) as { cards?: TcgtwRawCard[] };
        const items = json.cards ?? [];
        for (const raw of items) {
          const mapped = mapTcgtwCard(raw);
          const existing = this.cardsBySlug.get(mapped.slug);
          if (existing?.editions && existing.editions.length > 0) {
            mapped.editions = existing.editions;
          }
          if (existing?.translation) {
            mapped.translation = existing.translation;
          }
          this.cardsBySlug.set(mapped.slug, mapped);
        }
        this.saveCache();
        await translator.autoTranslateCatalog(Array.from(this.cardsBySlug.values()));
        console.log(`[CardCatalog] Synced ${this.cardsBySlug.size} cards from tcgtw.com.`);
        return this.cardsBySlug.size;
      }
    } catch (err) {
      console.error('[CardCatalog] Error syncing from tcgtw.com:', err);
    }
    return this.cardsBySlug.size;
  }

  saveCache(): void {
    try {
      if (!fs.existsSync(DATA_DIR)) {
        fs.mkdirSync(DATA_DIR, { recursive: true });
      }
      const list = Array.from(this.cardsBySlug.values());
      fs.writeFileSync(CACHE_FILE, JSON.stringify(list), 'utf-8');
    } catch (err) {
      console.error('[CardCatalog] Failed to save cache:', err);
    }
  }

  getBySlug(slug: string): CardData | undefined {
    return this.cardsBySlug.get(slug);
  }

  async fetchSingleCardIfMissing(slug: string, withEditions = false): Promise<CardData | undefined> {
    const existing = this.cardsBySlug.get(slug);
    if (existing && (!withEditions || (existing.editions && existing.editions.length > 0))) {
      return existing;
    }

    try {
      const res = await fetch(`${GATCG_API_BASE}/cards/${encodeURIComponent(slug)}`);
      if (!res.ok) return existing;
      const raw = (await res.json()) as RawGatchCard;
      const mapped = mapRawGatchCard(raw);
      if (existing) {
        existing.editions = mapped.editions;
        if (!existing.imageUrl) existing.imageUrl = mapped.imageUrl;
        this.saveCache();
        return existing;
      }
      this.cardsBySlug.set(mapped.slug, mapped);
      await translator.translateCard(mapped);
      this.saveCache();
      return mapped;
    } catch {
      return existing;
    }
  }

  search(params: {
    q?: string;
    element?: string;
    cardClass?: string;
    type?: string;
    speed?: string;
    costMax?: number;
    scriptedOnly?: boolean;
    page?: number;
    limit?: number;
  }): { items: CardData[]; total: number; page: number; totalPages: number } {
    let list = Array.from(this.cardsBySlug.values());

    if (params.q && params.q.trim()) {
      const q = params.q.trim().toLowerCase();
      list = list.filter(
        (c) =>
          c.name.toLowerCase().includes(q) ||
          (c.effectRaw ?? c.effect ?? '').toLowerCase().includes(q) ||
          (c.translation?.nameZh ?? '').toLowerCase().includes(q) ||
          (c.translation?.effectZh ?? '').toLowerCase().includes(q) ||
          c.subtypes.some((s) => s.toLowerCase().includes(q))
      );
    }

    if (params.element && params.element !== 'ALL') {
      const el = params.element.toUpperCase();
      list = list.filter((c) => c.elements.includes(el));
    }

    if (params.cardClass && params.cardClass !== 'ALL') {
      const cls = params.cardClass.toUpperCase();
      list = list.filter((c) => c.classes.includes(cls));
    }

    if (params.type && params.type !== 'ALL') {
      const t = params.type.toUpperCase();
      list = list.filter((c) => c.types.includes(t));
    }

    if (params.speed === 'FAST') {
      list = list.filter((c) => c.speed === true);
    } else if (params.speed === 'SLOW') {
      list = list.filter((c) => c.speed === false);
    }

    if (params.costMax !== undefined && !Number.isNaN(params.costMax)) {
      list = list.filter((c) => {
        const cost = c.costReserve ?? c.costMemory ?? 0;
        return cost <= params.costMax!;
      });
    }

    if (params.scriptedOnly) {
      list = list.filter((c) => c.scripted);
    }

    list.sort((a, b) => a.name.localeCompare(b.name));

    const limit = Math.min(Math.max(params.limit ?? 30, 1), 100);
    const total = list.length;
    const totalPages = Math.max(1, Math.ceil(total / limit));
    const page = Math.min(Math.max(params.page ?? 1, 1), totalPages);
    const start = (page - 1) * limit;

    return {
      items: list.slice(start, start + limit),
      total,
      page,
      totalPages,
    };
  }

  getAll(): CardData[] {
    return Array.from(this.cardsBySlug.values());
  }

  setTranslation(slug: string, translation: CardData['translation']): void {
    const card = this.cardsBySlug.get(slug);
    if (card) {
      card.translation = translation;
    }
  }
}

export const cardCatalog = new CardCatalogService();
