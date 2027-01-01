import React, { useEffect, useState } from 'react';
import { X, Layers, Languages, RefreshCw } from 'lucide-react';
import type { CardData, CardEdition } from '../types';
import { backFaceToCardData, loadTransformMap, type TransformBackFace } from '../utils/transformCards';

interface CardModalProps {
  card: CardData | null;
  onClose: () => void;
}

export const CardModal: React.FC<CardModalProps> = ({ card, onClose }) => {
  const [selectedEditionIdx, setSelectedEditionIdx] = useState(0);
  const [loadedEditions, setLoadedEditions] = useState<CardEdition[] | null>(null);
  const [showBack, setShowBack] = useState(false);
  const [backFace, setBackFace] = useState<TransformBackFace | null>(null);

  useEffect(() => {
    setSelectedEditionIdx(0);
    setLoadedEditions(null);
    setShowBack(false);
    setBackFace(null);
    if (!card) return;
    loadTransformMap().then((map) => {
      if (map[card.slug]) setBackFace(map[card.slug]);
    });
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

  const displayCard = showBack && backFace ? backFaceToCardData(card, backFace) : card;
  const editions =
    !showBack && loadedEditions && loadedEditions.length > 0
      ? loadedEditions
      : !showBack && card.editions && card.editions.length > 0
        ? card.editions
        : [];
  const activeEd = editions[selectedEditionIdx];
  const displayImg = showBack ? displayCard.imageUrl : activeEd?.imageUrl || card.imageUrl;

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
          {backFace && (
            <div className="flex w-full max-w-[300px] flex-col gap-1">
              <div className="flex items-center justify-between text-[11px] font-semibold text-slate-400">
                <span>🔄 雙面轉化卡</span>
                <span className={showBack ? 'text-amber-300' : 'text-[#4fd1c2]'}>
                  目前：{showBack ? (backFace.faceSide === 'FRONT' ? '原本正面' : '翻面（背面）') : (backFace.faceSide === 'FRONT' ? '目前翻面（背面）' : '原本正面')}
                </span>
              </div>
              <button
                onClick={() => setShowBack((v) => !v)}
                className={`inline-flex w-full items-center justify-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-bold transition ${
                  showBack
                    ? 'border-amber-400 bg-amber-500/20 text-amber-200 hover:bg-amber-500/30'
                    : 'border-[#4fd1c2]/50 bg-[#2f9c8f]/20 text-[#4fd1c2] hover:bg-[#2f9c8f]/30'
                }`}
              >
                <RefreshCw className="h-3.5 w-3.5" />
                {showBack
                  ? `🔄 返回${backFace.faceSide === 'FRONT' ? '目前翻面' : '原本正面'}：${card.translation?.nameZh || card.name}`
                  : `🔄 檢視${backFace.faceSide === 'FRONT' ? '原本正面' : '翻面（背面）'}：${backFace.nameZh || backFace.name}`}
              </button>
            </div>
          )}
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
            <h2 className="text-xl font-bold text-[#4fd1c2]">
              {displayCard.translation?.nameZh && displayCard.translation.nameZh !== displayCard.name
                ? `${displayCard.translation.nameZh} (${displayCard.name})`
                : displayCard.name}
            </h2>
            <p className="mt-0.5 text-xs text-slate-400">
              {displayCard.elements.join(' / ')} · {displayCard.classes.join(' / ') || 'Neutral'} ·{' '}
              {displayCard.types.join(' / ')}
            </p>
          </div>

          <div className="flex flex-wrap gap-1.5 text-xs">
            {displayCard.costReserve !== null && (
              <span className="rounded bg-slate-800 px-2.5 py-1 text-sky-300">
                Reserve: {displayCard.costReserve}
              </span>
            )}
            {displayCard.costMemory !== null && (
              <span className="rounded bg-slate-800 px-2.5 py-1 text-purple-300">
                Memory: {displayCard.costMemory}
              </span>
            )}
            {displayCard.level !== null && (
              <span className="rounded bg-slate-800 px-2.5 py-1 text-[#4fd1c2]">
                Lv.{displayCard.level}
              </span>
            )}
            {displayCard.power !== null && (
              <span className="rounded bg-slate-800 px-2.5 py-1 text-rose-300">
                PWR {displayCard.power}
              </span>
            )}
            {displayCard.life !== null && (
              <span className="rounded bg-slate-800 px-2.5 py-1 text-emerald-300">
                LIFE {displayCard.life}
              </span>
            )}
            <span className="rounded bg-slate-800 px-2.5 py-1 text-slate-300">
              {displayCard.speed ? 'Fast (快速)' : 'Slow (慢速)'}
            </span>
          </div>

          <div className="rounded-xl border border-[#2f9c8f]/35 bg-[#2f9c8f]/10 p-3.5">
            <div className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold text-[#4fd1c2]">
              <Languages className="h-3.5 w-3.5" />
              中文說明
            </div>
            <p className="whitespace-pre-wrap text-sm leading-relaxed text-slate-100">
              {displayCard.translation?.effectZh || '（無特殊效果）'}
            </p>
          </div>

          <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3.5">
            <div className="mb-1 text-xs font-semibold text-slate-400">英文原文</div>
            <p className="whitespace-pre-wrap text-xs leading-relaxed text-slate-300">
              {displayCard.effectRaw || displayCard.effect || '(No card effect text)'}
            </p>
          </div>
        </div>
      </div>
    </div>
  );
};
