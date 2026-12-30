import React, { useState } from 'react';
import { Languages, CheckCircle2, Wrench, ZoomIn } from 'lucide-react';
import type { CardData } from '../types';
import { CardModal } from './CardModal';

interface CardInspectorProps {
  card: CardData | null;
  onTranslated?: (slug: string, tr: CardData['translation']) => void;
}

const TYPE_ZH: Record<string, string> = {
  CHAMPION: '勇者',
  REGALIA: '王權',
  ALLY: '盟友',
  ACTION: '行動',
  ATTACK: '攻擊',
  ITEM: '物品',
  WEAPON: '武器',
  PHANTASIA: '幻象',
  DOMAIN: '領域',
  MASTERY: '精通',
  TOKEN: '衍生物',
};

export const CardInspector: React.FC<CardInspectorProps> = ({ card }) => {
  const [zoomed, setZoomed] = useState(false);

  if (!card) {
    return (
      <div className="flex h-full items-center justify-center rounded-xl border border-[#2f9c8f]/25 bg-[#111b38]/60 p-6 text-center text-sm text-slate-400">
        點選任意卡牌即可檢視卡圖、中文說明與英文原文
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col gap-3 overflow-y-auto rounded-xl border border-[#2f9c8f]/30 bg-[#111b38]/90 p-4">
      {card.imageUrl && (
        <div
          onClick={() => setZoomed(true)}
          title="點擊放大檢視與切換卡面版本"
          className="group relative mx-auto w-full max-w-[260px] shrink-0 cursor-pointer overflow-hidden rounded-xl border border-slate-700 bg-slate-950 shadow-xl aspect-[63/88]"
        >
          <img
            src={card.imageUrl}
            alt={card.name}
            className="h-full w-full object-contain transition group-hover:scale-105"
            loading="lazy"
          />
          <span className="absolute bottom-1.5 right-1.5 inline-flex items-center gap-1 rounded bg-black/75 px-2 py-0.5 text-[10px] text-white opacity-85 group-hover:opacity-100">
            <ZoomIn className="h-3 w-3" />
            放大 / 版本
          </span>
        </div>
      )}
      {zoomed && <CardModal card={card} onClose={() => setZoomed(false)} />}

      <div>
        <div className="flex items-start justify-between gap-2">
          <div>
            <h3 className="text-base font-bold text-[#4fd1c2]">
              {card.translation?.nameZh && card.translation.nameZh !== card.name
                ? `${card.translation.nameZh} (${card.name})`
                : card.name}
            </h3>
            <p className="text-xs text-slate-400">
              {card.elements.join(' / ')} · {card.classes.join(' / ') || 'Neutral'} ·{' '}
              {card.types.map((t) => TYPE_ZH[t] || t).join(' / ')}
            </p>
          </div>
          <span
            title={card.scripted ? '支援自動效果結算' : '可使用手動輔助模式'}
            className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium ${
              card.scripted
                ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
                : 'bg-amber-500/15 text-amber-300 border border-amber-500/30'
            }`}
          >
            {card.scripted ? <CheckCircle2 className="h-3 w-3" /> : <Wrench className="h-3 w-3" />}
            {card.scripted ? '自動結算' : '手動輔助'}
          </span>
        </div>

        <div className="mt-2 flex flex-wrap gap-1.5 text-xs">
          {card.costReserve !== null && (
            <span className="rounded bg-slate-800/90 px-2 py-0.5 text-sky-300">
              Reserve: {card.costReserve}
            </span>
          )}
          {card.costMemory !== null && (
            <span className="rounded bg-slate-800/90 px-2 py-0.5 text-purple-300">
              Memory: {card.costMemory}
            </span>
          )}
          {card.level !== null && (
            <span className="rounded bg-slate-800/90 px-2 py-0.5 text-[#4fd1c2]">
              Lv.{card.level}
            </span>
          )}
          {card.power !== null && (
            <span className="rounded bg-slate-800/90 px-2 py-0.5 text-rose-300">
              PWR {card.power}
            </span>
          )}
          {card.life !== null && (
            <span className="rounded bg-slate-800/90 px-2 py-0.5 text-emerald-300">
              LIFE {card.life}
            </span>
          )}
          <span className="rounded bg-slate-800/90 px-2 py-0.5 text-slate-300">
            {card.speed ? 'Fast (快速)' : 'Slow (慢速)'}
          </span>
        </div>
      </div>

      {/* 中文說明區 (tcgtw.com/ga 格式) */}
      <div className="rounded-lg border border-[#2f9c8f]/35 bg-[#2f9c8f]/10 p-3">
        <div className="mb-1.5 flex items-center justify-between">
          <span className="flex items-center gap-1.5 text-xs font-semibold text-[#4fd1c2]">
            <Languages className="h-3.5 w-3.5" />
            中文說明
          </span>
          {card.translation && (
            <span className="rounded bg-slate-900/80 px-1.5 py-0.5 text-[10px] text-slate-300">
              {card.translation.source === 'tcgtw' ? 'tcgtw 繁中圖鑑' : '規則詞庫'}
            </span>
          )}
        </div>
        <p className="whitespace-pre-wrap text-sm leading-relaxed text-slate-100">
          {card.translation?.effectZh || '（無特殊效果）'}
        </p>
      </div>

      {/* 英文原文區 */}
      <div className="rounded-lg border border-slate-800 bg-slate-950/70 p-3">
        <div className="mb-1 text-xs font-semibold text-slate-400">英文原文</div>
        <p className="whitespace-pre-wrap text-xs leading-relaxed text-slate-300">
          {card.effectRaw || card.effect || '(No card effect text)'}
        </p>
      </div>
    </div>
  );
};
