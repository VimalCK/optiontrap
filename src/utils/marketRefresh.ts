import { isMarketLive } from './marketStatus';

/**
 * Runs `load` every `everyMs` while the market is live, until the returned function is called. A turn is skipped
 * while the last load is still running, so a slow server never has several waiting.
 */
export function startMarketRefresh(load: () => Promise<void>, everyMs: number): () => void {
  let loading = false;
  const timer = setInterval(async () => {
    if (loading || !isMarketLive()) return;
    loading = true;
    try {
      await load();
    } finally {
      loading = false;
    }
  }, everyMs);
  return () => clearInterval(timer);
}
