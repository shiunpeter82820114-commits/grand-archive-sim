import React, { useEffect, useState } from 'react';
import { X, Layers, Languages } from 'lucide-react';
import type { CardData, CardEdition } from '../types';

interface CardModalProps {
  card: CardData | null;
  onClose: () => void;
}

export const CardModal: React.FC<CardModalProps> = ({ card, onClose }) => {
  const [selectedEditionIdx, setSelectedEditionIdx] = useState(0);
  const [loadedEditions, setLoadedEditions] = useState<CardEdition[] | null>(null);

  useEffect(() => {
    setSelectedEditionIdx(0);
    setLoadedEditions(null);
    if (!card) return;
    if (!card.editions || card.editions.length === 0) {
      fetch(`/api/cards/${encodeURIComponent(card.slug)}?withEditions=true`)
        .then((r) => (r.ok ? r.json() : null))
        .then((full: CardData | null) => {
          if (full?.editions && full.editions.length > 0) {
            setLoadedEditions(full.editions);
          }
        })
        .catch(() => {});
    }
  }, [card?.slug]);

  useEffect(() => {
    if (!card) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [card, onClose]);

  if (!card) return null;

  const editions =
    loadedEditions && loadedEditions.length > 0
      ? loadedEditions
      : card.editions && card.editions.length > 0
        ? card.editions
        : [];
  const activeEd = editions[selectedEditionIdx];
  const displayImg = activeEd?.imageUrl || card.imageUrl;

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-xs"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="relative grid max-h-[90vh] w-full max-w-4xl grid-cols-1 gap-5 overflow-y-auto rounded-2xl border border-[#2f9c8f]/40 bg-[#111b38] p-5 shadow-2xl md:grid-cols-12"
      >
        <button
          onClick={onClose}
          className="absolute right-3 top-3 rounded-lg bg-slate-800/80 p-1.5 text-slate-300 hover:bg-slate-700 hover:text-white"
        >
          <X className="h-4 w-4" />
        </button>

        {/* Left: High-res 63/88 Card Image + Edition Switcher */}
        <div className="flex flex-col items-center gap-3 md:col-span-5">
          <div className="w-full max-w-[300px] overflow-hidden rounded-xl border border-slate-700 bg-slate-950 shadow-xl aspect-[63/88]">
            {displayImg ? (
              <img src={displayImg} alt={card.name} className="h-full w-full object-contain" />
            ) : (
              <div className="flex h-full items-center justify-center p-4 text-center text-sm text-slate-400">
                {card.name}
              </div>
            )}
          </div>

          {editions.length > 1 && (
            <div className="w-full max-w-[300px]">
              <label className="mb-1 flex items-center gap-1.5 text-xs font-semibold text-[#4fd1c2]">
                <Layers className="h-3.5 w-3.5" />
                切換卡面版本 ({editions.length} 種版本)
              </label>
              <select
                value={selectedEditionIdx}
                onChange={(e) => setSelectedEditionIdx(Number(e.target.value))}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-200"
              >
                {editions.map((ed, idx) => (
                  <option key={`${ed.uuid}-${idx}`} value={idx}>
                    [{ed.setPrefix || 'SET'}] #{ed.collectorNumber || '000'} · 稀有度 {ed.rarity}{' '}
                    {ed.isDefault ? '(標準版)' : '(高版本/異圖)'}
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>

        {/* Right: Card Details */}
        <div className="flex flex-col gap-3 md:col-span-7 md:pr-6">
          <div>
            <h2 className="text-xl font-bold text-[#4fd1c2]">{card.name}</h2>
            <p className="mt-0.5 text-xs text-slate-400">
              {card.elements.join(' / ')} · {card.classes.join(' / ') || 'Neutral'} ·{' '}
              {card.types.join(' / ')}
            </p>
          </div>

          <div className="flex flex-wrap gap-1.5 text-xs">
            {card.costReserve !== null && (
              <span className="rounded bg-slate-800 px-2.5 py-1 text-sky-300">
                Reserve: {card.costReserve}
              </span>
            )}
            {card.costMemory !== null && (
              <span className="rounded bg-slate-800 px-2.5 py-1 text-purple-300">
                Memory: {card.costMemory}
              </span>
            )}
            {card.level !== null && (
              <span className="rounded bg-slate-800 px-2.5 py-1 text-[#4fd1c2]">
                Lv.{card.level}
              </span>
            )}
            {card.power !== null && (
              <span className="rounded bg-slate-800 px-2.5 py-1 text-rose-300">
                PWR {card.power}
              </span>
            )}
            {card.life !== null && (
              <span className="rounded bg-slate-800 px-2.5 py-1 text-emerald-300">
                LIFE {card.life}
              </span>
            )}
            <span className="rounded bg-slate-800 px-2.5 py-1 text-slate-300">
              {card.speed ? 'Fast (快速)' : 'Slow (慢速)'}
            </span>
          </div>

          <div className="rounded-xl border border-[#2f9c8f]/35 bg-[#2f9c8f]/10 p-3.5">
            <div className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold text-[#4fd1c2]">
              <Languages className="h-3.5 w-3.5" />
              中文說明
            </div>
            <p className="whitespace-pre-wrap text-sm leading-relaxed text-slate-100">
              {card.translation?.effectZh || '（無特殊效果）'}
            </p>
          </div>

          <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3.5">
            <div className="mb-1 text-xs font-semibold text-slate-400">英文原文</div>
            <p className="whitespace-pre-wrap text-xs leading-relaxed text-slate-300">
              {card.effectRaw || card.effect || '(No card effect text)'}
            </p>
          </div>
        </div>
      </div>
    </div>
  );
};
