import { useCallback, useEffect, useRef } from 'react';
import { startMarketRefresh } from '@/utils/marketRefresh';

/**
 * Runs `load` now and every `everyMs` in market hours, and returns a function that runs it at once. The newest load
 * wins: one still running is aborted, so it can't bring back what has changed since. `load` must be stable
 * (useCallback) and set nothing once its signal is aborted.
 */
export function useMarketRefresh(load: (signal: AbortSignal) => Promise<void>, everyMs: number): () => Promise<void> {
  const latestRef = useRef<AbortController | null>(null);

  const reload = useCallback(async () => {
    latestRef.current?.abort();
    const controller = new AbortController();
    latestRef.current = controller;
    await load(controller.signal);
  }, [load]);

  useEffect(() => {
    reload();
    const stopRefresh = startMarketRefresh(reload, everyMs);
    return () => {
      stopRefresh();
      latestRef.current?.abort();
    };
  }, [reload, everyMs]);

  return reload;
}
