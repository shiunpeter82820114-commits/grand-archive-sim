import React, { useEffect, useState } from 'react';
import type { CardData } from '../types';
import { loadTransformMap, type TransformBackFace } from '../utils/transformCards';

interface HoverCardPreviewProps {
  card: CardData | null;
  positionClassName?: string;
}

export const HoverCardPreview: React.FC<HoverCardPreviewProps> = ({
  card,
  positionClassName = 'left-4 top-20',
}) => {
  const [backFace, setBackFace] = useState<TransformBackFace | null>(null);

  useEffect(() => {
    setBackFace(null);
    if (!card) return;
    loadTransformMap().then((map) => {
      if (map[card.slug]) setBackFace(map[card.slug]);
    });
  }, [card?.slug]);

  if (!card) return null;

  return (
    <div
      className={`pointer-events-none fixed ${positionClassName} z-[60] flex w-64 flex-col overflow-hidden rounded-xl border border-[#4fd1c2]/70 bg-[#111b38]/95 p-2.5 shadow-2xl backdrop-blur-md`}
    >
      <div className="aspect-[63/88] w-full overflow-hidden rounded-lg bg-slate-950">
        {card.imageUrl ? (
          <img src={card.imageUrl} alt={card.name} className="h-full w-full object-contain" />
        ) : (
          <div className="flex h-full items-center justify-center p-3 text-center text-xs text-slate-400">
            {card.name}
          </div>
        )}
      </div>
      <div className="mt-2 text-xs font-bold text-[#4fd1c2]">
        {card.translation?.nameZh && card.translation.nameZh !== card.name
          ? `${card.translation.nameZh} (${card.name})`
          : card.name}
      </div>
      {backFace && (
        <div className="mt-1 rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-amber-300">
          🔄 雙面卡背面：{backFace.nameZh || backFace.name}（點擊卡牌可翻面預覽）
        </div>
      )}
      <div className="mt-1 line-clamp-5 whitespace-pre-wrap text-[11px] leading-relaxed text-slate-200">
        {card.translation?.effectZh || card.effectRaw || card.effect || '（無特殊效果）'}
      </div>
    </div>
  );
};
