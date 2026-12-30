import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { CardData, CardTranslation } from '../types.js';
import { cardCatalog } from './cardCatalog.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.resolve(__dirname, '../../data');
const TRANSLATION_CACHE_FILE = path.join(DATA_DIR, 'translations-zh.json');
const TCGTW_CACHE_FILE = path.join(DATA_DIR, 'tcgtw-zh.json');
const TCGTW_ZH_URL = 'https://tcgtw.com/data/ga/zh.json';

const KEYWORD_ZH_POSTPROCESS: Array<[RegExp, string]> = [
  [/\bOn Enter\s*[:：]/gi, '【進場時】'],
  [/\bOn Attack\s*[:：]/gi, '【攻擊時】'],
  [/\bOn Death\s*[:：]/gi, '【陣亡時】'],
  [/\bOn Hit\s*[:：]/gi, '【命中時】'],
  [/\bOn Materialize\s*[:：]/gi, '【物質化時】'],
  [/\[Class Bonus\]/gi, '【職業加成】'],
  [/\[Guo Jia Bonus\]/gi, '【郭嘉加成】'],
  [/\[([A-Za-z' ]+) Bonus\]/gi, '【$1 加成】'],
  [/\[Memory (\d+)\+\]/gi, '【記憶 $1+】'],
  [/\[Level (\d+)\+\]/gi, '【等級 $1+】'],
  [/\bFloating Memory\b/gi, '【浮動記憶】'],
  [/\bTrue Sight\b/gi, '【真視】'],
  [/\bSpellshroud\b/gi, '【法術護罩】'],
  [/\bIntercept\b/gi, '【攔截】'],
  [/\bTaunt\b/gi, '【嘲諷】'],
  [/\bStealth\b/gi, '【潛行】'],
  [/\bRanged (\d+)\b/gi, '【遠程射擊 $1】'],
  [/\bCleaving\b|\bCleave\b/gi, '【順劈】'],
  [/\bVigor\b/gi, '【活力】'],
  [/\bEfficiency\b/gi, '【效率】'],
  [/\bFoster\b/gi, '【培育】'],
  [/\bDivine Relic\b/gi, '【神聖遺物】'],
  [/\bglimpse (\d+)\b/gi, '窺視 $1 張牌 (glimpse $1)'],
  [/\bglimpse\b/gi, '窺視 (glimpse)'],
  [/\bempowered\b/gi, '強化 (empowered)'],
  [/\bdistant\b/gi, '遠程狀態 (distant)'],
  [/\bluxem\b/gi, '光屬性 (Luxem)'],
  [/\bExalted\b/gi, '崇高 (Exalted)'],
  [/\bSpell\b/g, '法術'],
  [/\bSummon\b/g, '召喚'],
];

function localizeKeywordsZh(rawZh: string): string {
  let out = rawZh.replace(/\*\*/g, '').replace(/\*(.*?)\*/g, '$1').trim();
  for (const [pattern, rep] of KEYWORD_ZH_POSTPROCESS) {
    out = out.replace(pattern, rep);
  }
  return out;
}
const CLAUSE_RULES: Array<[RegExp, string]> = [
  [/\[Class Bonus\]/gi, '【職業加成】'],
  [/\bClass Bonus\b/gi, '【職業加成】'],
  [/\[Memory (\d+)\+\]/gi, '【記憶 $1+】'],
  [/\bOn Enter:/gi, '【進場時】'],
  [/\bOn Attack:/gi, '【攻擊時】'],
  [/\bOn Death:/gi, '【陣亡時】'],
  [/\bOn Hit:/gi, '【命中時】'],
  [/Rest CARDNAME:/gi, '橫置此卡：'],
  [/Banish CARDNAME:/gi, '放逐此卡：'],
  [/Draw (\d+) cards?\.?/gi, '抽 $1 張牌。'],
  [/Draw a card\.?/gi, '抽一張牌。'],
  [/Deal (\d+) damage/gi, '造成 $1 點傷害'],
];

class TranslationService {
  private cache: Record<string, CardTranslation> = {};
  private tcgtwTexts: Record<string, string> = {};
  private tcgtwNormalized = new Map<string, string>();

  private normalizeKey(s: string): string {
    return s.replace(/\*\*|__/g, '').replace(/\s+/g, ' ').trim();
  }

  private indexTcgtw(texts: Record<string, string>): void {
    this.tcgtwTexts = texts;
    this.tcgtwNormalized.clear();
    for (const [en, zh] of Object.entries(texts)) {
      this.tcgtwNormalized.set(this.normalizeKey(en), zh);
    }
  }

  async syncTcgtw(): Promise<number> {
    try {
      const res = await fetch(TCGTW_ZH_URL);
      if (res.ok) {
        const json = (await res.json()) as { texts?: Record<string, string> };
        if (json.texts) {
          this.indexTcgtw(json.texts);
          fs.writeFileSync(TCGTW_CACHE_FILE, JSON.stringify(json.texts), 'utf-8');
          console.log(`[Translator] Synced ${Object.keys(json.texts).length} translations from tcgtw.com.`);
          return Object.keys(json.texts).length;
        }
      }
    } catch (err) {
      console.warn('[Translator] Failed to fetch tcgtw.com zh.json:', err);
    }
    return Object.keys(this.tcgtwTexts).length;
  }

  lookupTcgtw(card: CardData): string | undefined {
    const candidates = [card.effect, card.effectRaw].filter((x): x is string => Boolean(x));
    for (const c of candidates) {
      if (this.tcgtwTexts[c]) return this.tcgtwTexts[c];
      const withName = c.replace(/CARDNAME/g, card.name);
      if (this.tcgtwTexts[withName]) return this.tcgtwTexts[withName];
      const norm = this.normalizeKey(withName);
      if (this.tcgtwNormalized.has(norm)) return this.tcgtwNormalized.get(norm);
    }
    return undefined;
  }

  async init(): Promise<void> {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    if (fs.existsSync(TCGTW_CACHE_FILE)) {
      try {
        const texts = JSON.parse(fs.readFileSync(TCGTW_CACHE_FILE, 'utf-8')) as Record<string, string>;
        this.indexTcgtw(texts);
      } catch {
        // ignore
      }
    }
    if (Object.keys(this.tcgtwTexts).length === 0) {
      await this.syncTcgtw();
    }
    if (fs.existsSync(TRANSLATION_CACHE_FILE)) {
      try {
        this.cache = JSON.parse(fs.readFileSync(TRANSLATION_CACHE_FILE, 'utf-8'));
        for (const [slug, tr] of Object.entries(this.cache)) {
          cardCatalog.setTranslation(slug, tr);
        }
      } catch {
        // ignore
      }
    }
  }

  private saveCache(): void {
    try {
      if (!fs.existsSync(DATA_DIR)) {
        fs.mkdirSync(DATA_DIR, { recursive: true });
      }
      fs.writeFileSync(TRANSLATION_CACHE_FILE, JSON.stringify(this.cache), 'utf-8');
    } catch (err) {
      console.error('[Translator] Failed to save translation cache:', err);
    }
  }

  ruleTranslate(card: CardData): CardTranslation {
    let effectZh = (card.effectRaw ?? card.effect ?? '').trim();
    if (!effectZh) {
      effectZh = '（無特殊效果）';
    } else {
      const escapedName = card.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      effectZh = effectZh.replace(new RegExp(escapedName, 'g'), 'CARDNAME');
      for (const [pattern, replacement] of CLAUSE_RULES) {
        effectZh = effectZh.replace(pattern, replacement);
      }
      effectZh = effectZh.replace(/CARDNAME/g, card.name);
    }
    return {
      nameZh: card.name,
      effectZh: effectZh.trim(),
      source: 'glossary',
      updatedAt: new Date().toISOString(),
    };
  }

  async translateCard(card: CardData): Promise<CardTranslation> {
    const tcgtwZh = this.lookupTcgtw(card);
    if (tcgtwZh) {
      const tr: CardTranslation = {
        nameZh: card.name,
        effectZh: localizeKeywordsZh(tcgtwZh),
        source: 'tcgtw',
        updatedAt: new Date().toISOString(),
      };
      this.cache[card.slug] = tr;
      cardCatalog.setTranslation(card.slug, tr);
      return tr;
    }
    const fallback = this.ruleTranslate(card);
    this.cache[card.slug] = fallback;
    cardCatalog.setTranslation(card.slug, fallback);
    return fallback;
  }

  async autoTranslateCatalog(cards: CardData[]): Promise<void> {
    let updated = 0;
    for (const card of cards) {
      const tcgtwZh = this.lookupTcgtw(card);
      const existing = this.cache[card.slug];

      if (tcgtwZh) {
        const cleanZh = localizeKeywordsZh(tcgtwZh);
        if (!existing || existing.effectZh !== cleanZh || existing.source !== 'tcgtw') {
          const tr: CardTranslation = {
            nameZh: card.name,
            effectZh: cleanZh,
            source: 'tcgtw',
            updatedAt: new Date().toISOString(),
          };
          this.cache[card.slug] = tr;
          cardCatalog.setTranslation(card.slug, tr);
          updated++;
        }
      } else if (!existing) {
        const tr = this.ruleTranslate(card);
        this.cache[card.slug] = tr;
        cardCatalog.setTranslation(card.slug, tr);
        updated++;
      }
    }
    if (updated > 0) {
      this.saveCache();
      console.log(`[Translator] Updated ${updated} cards with tcgtw.com translations.`);
    }
  }
}

export const translator = new TranslationService();
