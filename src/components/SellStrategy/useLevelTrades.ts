import { useEffect, useState } from 'react';
import { getLevelTrades } from '@/services/levelTrades';
import { isAbortError } from '@/services/apiClient';
import { isMarketLive } from '@/utils/marketStatus';
import type { LevelTradeState } from '../../../shared/optionAnalysis/levelTrades.js';

/** The server works out a new minute 20 s after it closes; asking this often shows it within the minute. */
const POLL_MS = 15 * 1000;

/** An index's level trade state: loaded once, then refreshed while the market is live. Null for no index. */
export function useLevelTrades(underlying: string | null, signal: AbortSignal): { state: LevelTradeState | null; error: string | null } {
  const [state, setState] = useState<LevelTradeState | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setState(null);
    setError(null);
    if (!underlying) return undefined;
    const load = async () => {
      try {
        const next = await getLevelTrades(underlying, signal);
        if (signal.aborted) return;
        setState(next);
        setError(null);
      } catch (err) {
        if (!isAbortError(err)) setError(err instanceof Error ? err.message : 'Failed to load the level trades');
      }
    };
    load();
    const id = setInterval(() => { if (isMarketLive()) load(); }, POLL_MS);
    return () => clearInterval(id);
  }, [underlying, signal]);

  return { state, error };
}
