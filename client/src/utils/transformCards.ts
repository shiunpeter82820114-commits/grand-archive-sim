import type { CardData } from '../types';

export interface TransformBackFace {
  slug: string;
  name: string;
  nameZh?: string;
  types: string[];
  subtypes: string[];
  classes: string[];
  elements: string[];
  costMemory?: number | null;
  costReserve?: number | null;
  power: number | null;
  life: number | null;
  level: number | null;
  durability: number | null;
  effect: string | null;
  effectZh: string | null;
  imageUrl: string;
  faceSide?: 'FRONT' | 'BACK';
  partnerSlug?: string;
}

let transformCache: Record<string, TransformBackFace> | null = null;
let fetchPromise: Promise<Record<string, TransformBackFace>> | null = null;

export async function loadTransformMap(): Promise<Record<string, TransformBackFace>> {
  if (transformCache) return transformCache;
  if (!fetchPromise) {
    fetchPromise = fetch('/api/cards/transforms')
      .then((r) => (r.ok ? r.json() : {}))
      .then((data) => {
        transformCache = (data || {}) as Record<string, TransformBackFace>;
        return transformCache;
      })
      .catch(() => {
        transformCache = {};
        return transformCache;
      });
  }
  return fetchPromise;
}

export function getCachedBackFace(slug: string): TransformBackFace | null {
  return transformCache?.[slug] ?? null;
}

export function backFaceToCardData(front: CardData, back: TransformBackFace): CardData {
  return {
    ...front,
    slug: back.slug,
    name: back.name,
    types: back.types,
    subtypes: back.subtypes,
    classes: back.classes,
    elements: back.elements,
    costMemory: back.costMemory !== undefined ? back.costMemory : front.costMemory,
    costReserve: back.costReserve !== undefined ? back.costReserve : front.costReserve,
    power: back.power,
    life: back.life,
    level: back.level,
    durability: back.durability,
    effect: back.effect,
    effectRaw: back.effect,
    imageUrl: back.imageUrl || front.imageUrl,
    editions: [],
    translation: {
      nameZh: back.nameZh || back.name,
      effectZh: back.effectZh || back.effect || '',
      source: 'tcgtw',
      updatedAt: '',
    },
  };
}
