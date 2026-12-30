import React from 'react';
import type { CardData } from '../types';

interface HoverCardPreviewProps {
  card: CardData | null;
  positionClassName?: string;
}

export const HoverCardPreview: React.FC<HoverCardPreviewProps> = ({
  card,
  positionClassName = 'left-4 top-20',
}) => {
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
      <div className="mt-1 line-clamp-5 whitespace-pre-wrap text-[11px] leading-relaxed text-slate-200">
        {card.translation?.effectZh || card.effectRaw || card.effect || '（無特殊效果）'}
      </div>
    </div>
  );
};
