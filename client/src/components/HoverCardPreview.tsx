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
      className={`pointer-events-none fixed ${positionClassName} z-[60] flex ${
        backFace ? 'w-[510px] flex-row gap-3' : 'w-64 flex-col'
      } overflow-hidden rounded-xl border border-[#4fd1c2]/70 bg-[#111b38]/95 p-2.5 shadow-2xl backdrop-blur-md`}
    >
      <div className={backFace ? 'flex w-60 flex-col' : 'flex flex-col'}>
        <div className="mb-1 flex items-center justify-between text-[10px] font-bold text-[#4fd1c2]">
          <span>{backFace ? (backFace.faceSide === 'FRONT' ? '目前面（翻面）' : '目前面（正面）') : '卡牌預覽'}</span>
        </div>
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

      {backFace && (
        <div className="flex w-60 flex-col border-l border-amber-400/30 pl-3">
          <div className="mb-1 flex items-center justify-between text-[10px] font-bold text-amber-300">
            <span>🔄 {backFace.faceSide === 'FRONT' ? '原本正面' : '翻面（背面）'}</span>
            {backFace.power !== null && backFace.life !== null && (
              <span className="font-mono text-[10px] text-amber-200">
                ⚔{backFace.power} / ♥{backFace.life}
              </span>
            )}
          </div>
          <div className="aspect-[63/88] w-full overflow-hidden rounded-lg border border-amber-400/40 bg-slate-950">
            {backFace.imageUrl ? (
              <img src={backFace.imageUrl} alt={backFace.name} className="h-full w-full object-contain" />
            ) : (
              <div className="flex h-full items-center justify-center p-3 text-center text-xs text-slate-400">
                {backFace.name}
              </div>
            )}
          </div>
          <div className="mt-2 text-xs font-bold text-amber-300">
            {backFace.nameZh && backFace.nameZh !== backFace.name
              ? `${backFace.nameZh} (${backFace.name})`
              : backFace.name}
          </div>
          <div className="mt-1 line-clamp-5 whitespace-pre-wrap text-[11px] leading-relaxed text-slate-200">
            {backFace.effectZh || backFace.effect || '（無特殊效果）'}
          </div>
        </div>
      )}
    </div>
  );
};
