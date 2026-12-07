import { useEffect, useState } from 'react';

export type WakeLockState = 'idle' | 'active' | 'unsupported' | 'blocked';

export type WakeLockSentinelLike = {
  released?: boolean;
  release: () => Promise<void>;
  addEventListener?: (type: 'release', listener: () => void, options?: { once?: boolean }) => void;
  removeEventListener?: (type: 'release', listener: () => void) => void;
};

export type WakeLockApiLike = {
  request: (type: 'screen') => Promise<WakeLockSentinelLike>;
};

export function createWakeLockController(options?: {
  wakeLock?: WakeLockApiLike | null;
  onStateChange?: (state: WakeLockState) => void;
}) {
  const api =
    options && 'wakeLock' in options
      ? options.wakeLock
      : typeof navigator !== 'undefined' && typeof navigator.wakeLock?.request === 'function'
        ? (navigator.wakeLock as unknown as WakeLockApiLike)
        : null;

  let wanted = false;
  let requesting = false;
  let sentinel: WakeLockSentinelLike | null = null;
  let releaseListener: (() => void) | null = null;
  let state: WakeLockState = 'idle';

  const setState = (next: WakeLockState) => {
    if (state === next) return;
    state = next;
    options?.onStateChange?.(next);
  };

  const clearSentinelRef = () => {
    if (sentinel && releaseListener) {
      sentinel.removeEventListener?.('release', releaseListener);
    }
    sentinel = null;
    releaseListener = null;
  };

  const acquire = async (): Promise<void> => {
    if (!wanted || requesting || (sentinel && !sentinel.released)) return;
    if (!api) {
      setState('unsupported');
      return;
    }
    requesting = true;
    try {
      const next = await api.request('screen');
      if (!wanted) {
        await next.release().catch(() => {});
        return;
      }
      clearSentinelRef();
      sentinel = next;
      releaseListener = () => {
        if (sentinel === next) {
          clearSentinelRef();
          if (!wanted) setState('idle');
        }
      };
      next.addEventListener?.('release', releaseListener, { once: true });
      setState('active');
    } catch {
      if (wanted) setState('blocked');
    } finally {
      requesting = false;
    }
  };

  return {
    getState: () => state,
    start: async () => {
      wanted = true;
      await acquire();
    },
    handleVisibilityChange: async (isVisible: boolean) => {
      if (wanted && isVisible) {
        await acquire();
      }
    },
    stop: async () => {
      wanted = false;
      const current = sentinel;
      clearSentinelRef();
      setState('idle');
      if (current && !current.released) {
        await current.release().catch(() => {});
      }
    },
  };
}

/**
 * Keeps the device screen awake via the Screen Wake Lock API while `active` is true,
 * automatically re-acquiring on tab visibility return and releasing on completion/unmount.
 */
export function useScreenWakeLock(active: boolean): WakeLockState {
  const [state, setState] = useState<WakeLockState>('idle');

  useEffect(() => {
    if (!active) return;
    const controller = createWakeLockController({ onStateChange: setState });
    void controller.start();

    const onVisibility = () => {
      void controller.handleVisibilityChange(document.visibilityState === 'visible');
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      void controller.stop();
    };
  }, [active]);

  return active ? state : 'idle';
}
