import { useEffect, useState } from 'react';

export type DeviceModeOverride = 'auto' | 'mobile' | 'desktop';

const STORAGE_KEY = 'ga_sim_device_mode';
const MOBILE_UA_RE = /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i;

function detectIsMobileUA(): boolean {
  if (typeof navigator === 'undefined') return false;
  return MOBILE_UA_RE.test(navigator.userAgent || '');
}

function detectIsNarrow(): boolean {
  if (typeof window === 'undefined') return false;
  return window.innerWidth < 768;
}

export function useDeviceMode() {
  const [mode, setModeState] = useState<DeviceModeOverride>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved === 'mobile' || saved === 'desktop' || saved === 'auto') return saved;
    } catch {
      // ignore
    }
    return 'auto';
  });

  const [isMobileUA] = useState<boolean>(detectIsMobileUA);
  const [isNarrow, setIsNarrow] = useState<boolean>(detectIsNarrow);

  useEffect(() => {
    const onResize = () => setIsNarrow(detectIsNarrow());
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const setMode = (next: DeviceModeOverride) => {
    setModeState(next);
    try {
      localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // ignore
    }
  };

  const isMobile =
    mode === 'mobile' ? true : mode === 'desktop' ? false : isMobileUA || isNarrow;

  return {
    isMobile,
    isMobileUA,
    isNarrow,
    mode,
    setMode,
  };
}
